/**
 * Durable session skill catalog and model-facing `skill` loader tool.
 *
 * @module @phoenix-ai/dsh-tool-skill
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { naturalCreationSkill } from './natural-intent.js'
import { registerOpenClawAgentBridge } from './openclaw-agent-bridge.js'
import { registerOpenClawReadBridge } from './openclaw-read-bridge.js'
import { registerOpenClawPluginTools } from './openclaw-plugin-bridge.js'
import type { Context } from '@phoenix-ai/cordis'
import z from '@phoenix-ai/schemastery'
import type { Agent, PreStepDecision } from '@phoenix-ai/dsh-agent'
import { defineTool } from '@phoenix-ai/dsh-tools'
import { createUserMessage } from '@phoenix-ai/dsh-llm'
import type { UserMessage } from '@phoenix-ai/dsh-session'
import {
  adaptSkillDefinition,
  escapeText,
  isModelInvocable,
  isSkillName,
  isUserInvocable,
  renderSkillContent,
  type EnglishSkillOverlay,
  type SkillDefinition,
  type SkillInvocationSource,
  type SkillSummary,
} from '@phoenix-ai/dsh-skill'

export const name = 'tool-skill'
export const inject = ['agents', 'tools', 'skills']

const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500
/**
 * Durable provider and item records for one published session skill catalog. The catalog is a
 * `catalog`-form context, so it records the entries it published beside the
 * model-facing prose: a consumer presenting the list must not re-parse the
 * `<available_skills>` block, whose framing exists for the model.
 */
export interface SkillCatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  /** Marks a replacement catalog rather than this session's first publication. */
  readonly update?: true
  /** Exactly the entries this message published, in catalog order. */
  readonly entries: readonly { readonly name: string; readonly description: string }[]
}

declare module '@phoenix-ai/dsh-llm' {
  interface MessageSourceMap {
    'skill-catalog': SkillCatalogSource
  }
}

/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(
  skills: SkillSummary[],
  descriptionMaxLength: number,
): SkillCatalogSource['entries'] {
  return skills.map(skill => ({
    name: skill.name,
    description: catalogDescription(skill.description, descriptionMaxLength),
  }))
}

/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /** Language used for generated operational preflight text. */
  locale?: 'es' | 'en'
  /** Local root containing the reviewed English `overlays.json` catalog. */
  englishOverlayRoot?: string
}

/** Validate and default the model-facing skill catalog configuration. */
export const Config: z<Config> = z.object({
  catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH),
  locale: z.union(['es', 'en'] as const).default('es'),
  englishOverlayRoot: z.string().required(false),
})

/**
 * Register the model-facing skill loader and its visibility-matched
 * durable session catalog. The catalog is emitted only when the calling agent
 * resolves this plugin's exact tool registration; a restriction or scoped
 * same-name shadow therefore removes both the schema and its call guidance.
 */
export function apply(ctx: Context, config: Config = {}): void {
  registerOpenClawReadBridge(ctx)
  registerOpenClawPluginTools(ctx)
  registerOpenClawAgentBridge(ctx)
  const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH
  const locale = config.locale ?? 'es'
  const englishOverlayRoot = config.englishOverlayRoot ?? join(homedir(), '.agents', 'skills-en')
  const englishOverlays = locale === 'en'
    ? readEnglishOverlayCatalog(englishOverlayRoot)
    : Promise.resolve<Record<string, EnglishSkillOverlay>>({})
  assertPositiveInteger('catalogDescriptionMaxLength', catalogDescriptionMaxLength, 3)
  // Replaying the same claimed user message must not reinject a large skill
  // at every model step. A new user message gets a new ID and may reactivate it.
  const naturalActivations = new WeakMap<Agent, Set<string>>()

  const skillTool = defineTool({
    name: 'skill',
    description: 'Load the full instructions for an available skill. Call this with the exact skill name from the session skill catalog before acting on a task that names or clearly matches that skill.',
    parameters: {
      name: { type: 'string', required: true, description: 'The exact skill name from the available skills list.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          resourceBase: {
            oneOf: [
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'directory' },
                  path: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'url' },
                  url: { type: 'string', required: true },
                },
              },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', required: true, const: 'opaque' },
                  description: { type: 'string', required: true },
                },
              },
            ],
          },
          content: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSkillContent(value) }],
    },
    async execute(args, exec) {
      if (!isSkillName(args.name)) {
        throw new Error(`invalid skill name "${args.name}"`)
      }
      // The agent is its own scope key, so the lookup resolves the layered
      // registry exactly as this agent's composition sees it.
      const lookup = { cwd: exec.agent?.session.header.cwd, signal: exec.signal, scope: exec.agent }
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name)
      if (!summary) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (!isModelInvocable(summary)) {
        throw new Error(`skill "${args.name}" is not available for model invocation`)
      }
      const skill = await ctx.skills.get(args.name, lookup)
      if (!skill) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (!isModelInvocable(skill)) {
        throw new Error(`skill "${args.name}" is not available for model invocation`)
      }
      const adapted = await adaptForAgent(ctx, skill, exec.agent, locale, englishOverlays)
      return {
        name: adapted.name,
        provider: adapted.provider,
        ...adapted.resourceBase !== undefined ? {
          resourceBase: { ...adapted.resourceBase },
        } : {},
        content: adapted.content,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read', rawInput: args.name }
    },
  })
  ctx.tools.register(skillTool)
  // Model-facing discovery for the complete scoped catalog. The actual skill
  // loader and visibility policy are unchanged; search never executes a skill.
  ctx.tools.register(defineTool({
    name: 'skill_search',
    description: 'Find available task skills by exact name or keywords. Returns a small page of names and summaries; use skill to load instructions.',
    parameters: {
      query: { type: 'string', description: 'Skill name or task keywords. Empty lists the next page.' },
      offset: { type: 'integer', description: 'Page offset (default 0).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text' as const, text: value }] },
    async execute(args, exec) {
      if (ctx.tools.get(skillTool.name, exec.agent) !== skillTool) {
        throw new Error('Skill loader is not available in this scope.')
      }
      const normalize = (value: string): string => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
      const query = normalize((args.query ?? '').trim().slice(0, 160))
      const words = [...new Set(query.match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])]
        .filter(word => !/^(?:que|como|para|con|del|las|los|una|the|and|for)$/u.test(word))
      const available = (await ctx.skills.list({ cwd: exec.agent?.session.header.cwd, signal: exec.signal, scope: exec.agent })).filter(isModelInvocable)
      const local = (exec.agent?.session.requestContext()?.provider ?? exec.agent?.options.provider) === 'phoenix-local'
      const ranked = available.map((skill, index) => {
        const name = normalize(skill.name)
        const desc = normalize(skill.description)
        let score = query === name ? 10000 : 0
        for (const word of words) score += name.includes(word) ? 100 : desc.includes(word) ? 10 : 0
        return { skill, index, score }
      }).filter(entry => query === '' || entry.score > 0)
        .sort((a, b) => b.score - a.score || a.index - b.index)
      // Local models often search for a subject rather than a skill's
      // English identifier. Fall back to known domain aliases only when the
      // literal search missed, and only within this agent's visible catalog.
      if (local && query !== '' && ranked.length === 0) {
        const aliases = [
          {
            name: 'clinical-guidance',
            pattern: /\b(?:tiroides|thyroid|endocrin\w*|hormon\w*|salud|medicin\w*|medical|clinic\w*|sintomas?)\b/u,
          },
          {
            name: 'clinical-guidance',
            pattern: /\b(?:diagnostic\w*|tratamiento\w*|treatment\w*)\b/u,
          },
          { name: 'universal-office', pattern: /\b(?:word|excel|powerpoint|spreadsheet|hoja de calculo|documento\w*|office)\b/u },
          { name: 'game-development', pattern: /\b(?:videojuego\w*|juegos?|videogame\w*|game\w*)\b/u },
        ]
        for (const [index, skill] of available.entries()) {
          if (aliases.some(alias => alias.name === skill.name && alias.pattern.test(query))) {
            ranked.push({ skill, index, score: 1 })
          }
        }
      }
      const offset = Math.min(ranked.length, Math.max(0, args.offset ?? 0))
      const page = ranked.slice(offset, offset + 6).map(({ skill }) => ({
        name: skill.name, description: catalogDescription(skill.description, 100),
      }))
      return JSON.stringify({ total: ranked.length, nextOffset: offset + page.length < ranked.length ? offset + page.length : null,
        skills: page, ...(local && ranked.length === 0 ? {
          guidance: 'No matching skill, not a missing capability. Try a broader domain or exact skill name,'
            + ' use tool_search for relevant tools, or answer directly when no skill or tool is needed.',
        } : {}) })
    },
  }))

  // Skill activation: user-explicit /name gestures plus high-confidence
  // natural user requests (e.g. a newly requested game). A claimed message
  // whose first line
  // starts with `/<name>` naming a user-invocable skill is a deterministic
  // load gesture. The rendered body enters this step as injected
  // instructions context appended after every other injection — background
  // first (workspace rules, runtime policy, the catalog), the material the
  // model must act on last, closest to its answer. Registration order makes
  // that placement deterministic: this listener registers before the catalog
  // listener, so the waterfall hands it the catalog-bearing list to extend.
  // Only `source.kind === 'user'` messages are scanned — external text
  // cannot forge the gesture — and a token naming no user-invocable skill
  // stays ordinary prose (the command registry is a different closed
  // namespace, resolved client-side before a line ever becomes a prompt).
  // This is the only entry point for `disable-model-invocation` skills; the
  // catalog and the `skill` tool below never see them.
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const explicit = invokedSkillNames(messages)
    // A plain request such as "haz un juego de carreras" must activate its
    // installed skill without requiring the user to name skill/tool/path.
    // Only the LAST genuinely user-authored claim is eligible, never a
    // tool result, recovered transcript note or retrieved page.
    const currentUser = messages.findLast(message => message.source.kind === 'user')
    const natural = currentUser === undefined ? undefined : naturalCreationSkill(
      currentUser.content.filter(block => block.type === 'text').map(block => block.text).join(' '),
    )
    const auto = natural !== undefined
      && currentUser !== undefined
      && !naturalActivations.get(agent)?.has(currentUser.id)
      && ctx.tools.get(skillTool.name, agent) === skillTool
      ? natural : undefined
    const names = [...explicit, ...(auto !== undefined && !explicit.includes(auto) ? [auto] : [])]
    if (names.length === 0) return decision
    signal.throwIfAborted()
    const lookup = { cwd: agent.session.header.cwd, signal, scope: agent }
    const injections: UserMessage[] = []
    let activatedNatural = false
    for (const name of names) {
      const skill = await ctx.skills.get(name, lookup)
      signal.throwIfAborted()
      // Natural selection respects model visibility. Explicit /skill gestures
      // retain user-invocable policy, including intentional hidden skills.
      if (skill === undefined
        || (name === auto && !explicit.includes(name) ? !isModelInvocable(skill) : !isUserInvocable(skill))) continue
      const adapted = await adaptForAgent(ctx, skill, agent, locale, englishOverlays)
      const source: SkillInvocationSource = { kind: 'skill-invocation', name, form: 'instructions' }
      injections.push(createUserMessage({
        content: [{ type: 'text', text: renderSkillContent(adapted) }],
        source,
      }))
      if (name === auto && !explicit.includes(name)) activatedNatural = true
    }
    if (injections.length === 0) return decision
    if (activatedNatural && currentUser !== undefined) {
      const ids = naturalActivations.get(agent) ?? new Set<string>()
      ids.add(currentUser.id)
      naturalActivations.set(agent, ids)
    }
    return { kind: 'enter', messages: [...decision.messages, ...injections] }
  })

  // Register after the tool so reverse teardown removes guidance first. Exact definition
  // identity prevents a scoped shadow merely named `skill` from inheriting this catalog.
  //
  // The comparison is against the definition this plugin registered, not against
  // a lookup of its own name: `register()` files into the CALLING context's
  // scope, so a plugin mounted inside an agent preset registers for that agent
  // alone and an unscoped lookup correctly finds nothing.
  ctx.on('agent/pre-step', async (
    { agent, signal, fastConversation, toolFreeConversation },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    // Defer catalog refresh for strict conversation even when native tool
    // discovery remains exposed. The next substantive step refreshes it.
    if (decision.kind === 'reject' || fastConversation === true || toolFreeConversation === true) return decision
    signal.throwIfAborted()
    const toolVisible = ctx.tools.get(skillTool.name, agent) === skillTool
    const snapshot = toolVisible
      ? await ctx.skills.snapshot({ cwd: agent.session.header.cwd, signal, scope: agent })
      : { skills: [], complete: true }
    signal.throwIfAborted()
    if (!snapshot.complete) return decision
    const skills = snapshot.skills.filter(isModelInvocable)
    const entries = catalogSourceEntries(skills, catalogDescriptionMaxLength)
    const digest = digestCatalogEntries(entries)
    const history = catalogHistory(agent)
    const existing = catalogMessage(decision.messages)
    if (history.visibleDigest === digest) {
      return existing === undefined
        ? decision
        : { kind: 'enter', messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    if (existing !== undefined && digestCatalogEntries(existing.entries) === digest) return decision
    if (!history.published && skills.length === 0) {
      return existing === undefined
        ? decision
        : { kind: 'enter', messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    const catalog = history.published
      ? renderCatalogUpdate(entries)
      : renderCatalogMessage(entries)
    return {
      kind: 'enter',
      messages: existing === undefined
        ? [...decision.messages, catalog]
        : decision.messages.map(message => message.id === existing.message.id ? catalog : message),
    }
  })
}

async function adaptForAgent(
  ctx: Context,
  skill: SkillDefinition,
  agent: Agent | undefined,
  locale: 'es' | 'en',
  englishOverlays: Promise<Record<string, EnglishSkillOverlay>>,
): Promise<SkillDefinition> {
  const capabilities = new Set(ctx.tools.schemas(agent).map(schema => schema.name))
  const overlay = locale === 'en' ? (await englishOverlays)[skill.name] : undefined
  return adaptSkillDefinition(skill, capabilities, locale, overlay)
}

function renderCatalogMessage(entries: SkillCatalogSource['entries']): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      entries,
    },
  })
}

function renderCatalogUpdate(entries: SkillCatalogSource['entries']): UserMessage {
  const availability = entries.length === 0
    ? [
      'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
      'A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.',
    ]
    : [
      'Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries),
        '</available_skills>',
        '',
        ...availability,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
    },
  })
}

/**
 * Model-facing catalog lines, projected from the same entries the source records.
 * The pseudo-XML escaping belongs to this frame, not to the published fact, so it
 * is applied here and never stored. Names are `isSkillName`-validated and carry
 * no escapable character.
 */
function renderCatalogEntries(entries: SkillCatalogSource['entries']): string[] {
  return entries.map(entry => `- \`${entry.name}\`: ${escapeText(entry.description)}`)
}

/**
 * Catalog identity over the durable entry list rather than the rendered prose.
 * The entries are what changes; the surrounding `<system-reminder>` framing is
 * written for the model and must not decide whether a republish is needed.
 */
function digestCatalogEntries(entries: SkillCatalogSource['entries']): string {
  // JSON per entry rather than a separator character: every separator is itself
  // a legal description character, so only quoting makes the boundary exact.
  const canonical = entries.map(entry => JSON.stringify([entry.name, entry.description])).join('\n')
  return createHash('sha256')
    .update(canonical)
    .digest('hex')
}

/**
 * Entries of one durable catalog message, or undefined when the record is not a
 * usable catalog.
 *
 * `agent.session.events` may be a resumed, forked, or externally written seed,
 * and seed validation only guarantees a source object with a non-empty `kind`;
 * no per-kind field is checked there. An unreadable record is therefore treated
 * as "not this plugin's catalog" — the posture the replaced content digest had —
 * rather than throwing inside the step listener, which would fail every
 * subsequent turn of that session.
 */
function readCatalogEntries(source: unknown): SkillCatalogSource['entries'] | undefined {
  const entries = (source as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return undefined
  const readable: { name: string; description: string }[] = []
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { name, description } = entry as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || name === '' || typeof description !== 'string') return undefined
    readable.push({ name, description })
  }
  return readable
}

function catalogHistory(agent: Agent): { visibleDigest?: string; published: boolean } {
  const visible = new Set(agent.session.surface.nodes)
  const events = agent.session.events
  let published = false
  for (let index = events.length - 1; index >= 0; index -= 1) {
    // The loop bounds prove the read-only event view contains this index.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const event = events[index]!
    if (event.type !== 'user/message' || event.data.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(event.data.source)
    if (entries === undefined) continue
    const digest = digestCatalogEntries(entries)
    published = true
    if (visible.has(event.seq)) return { visibleDigest: digest, published }
  }
  return { published }
}

function catalogMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; entries: SkillCatalogSource['entries'] } | undefined {
  for (const message of messages) {
    if (message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { message, entries }
  }
  return undefined
}

/** Normalized, length-bounded description exactly as the catalog publishes it (unescaped). */
function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3)}...`
}

function assertPositiveInteger(name: string, value: number, minimum = 1): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`)
  }
}

/**
 * A whitespace-bounded `/name` or `./name` token (the public skill-name
 * grammar) anywhere in the text — the same word-boundary shape the transcript
 * chip decoration uses, so a gesture reads as one wherever it sits in the
 * sentence. A second `/` or any non-boundary character breaks the match, which
 * keeps file paths (`/usr/bin`, `foo/name`) and fractions (`5/8`) out.
 */
async function readEnglishOverlayCatalog(root: string): Promise<Record<string, EnglishSkillOverlay>> {
  const filePath = join(root, 'overlays.json')
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return {}
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`tool-skill: invalid English overlay JSON at ${filePath}`, { cause: error })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`tool-skill: English overlay catalog must be an object at ${filePath}`)
  }
  const catalog: Record<string, EnglishSkillOverlay> = {}
  for (const [name, value] of Object.entries(parsed)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`tool-skill: overlay "${name}" must be an object`)
    }
    const candidate = value as { description?: unknown; whenToUse?: unknown; content?: unknown }
    if (typeof candidate.content !== 'string' || candidate.content.length === 0) {
      throw new Error(`tool-skill: overlay "${name}" requires non-empty content`)
    }
    if (candidate.description !== undefined && typeof candidate.description !== 'string') {
      throw new Error(`tool-skill: overlay "${name}" has an invalid description`)
    }
    if (candidate.whenToUse !== undefined && typeof candidate.whenToUse !== 'string') {
      throw new Error(`tool-skill: overlay "${name}" has an invalid whenToUse`)
    }
    catalog[name] = {
      content: candidate.content,
      ...(candidate.description !== undefined ? { description: candidate.description } : {}),
      ...(candidate.whenToUse !== undefined ? { whenToUse: candidate.whenToUse } : {}),
    }
  }
  return catalog
}

const SKILL_GESTURE = /(^|\s)(?:\.\/|\/)([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/**
 * `/name` gesture tokens from the claimed user messages, deduplicated in
 * first-seen order. Every text block of direct user input is scanned; no
 * other source can forge a gesture.
 * @param messages - the step's claimed batch.
 * @returns candidate skill names, unvalidated against the registry.
 */
function invokedSkillNames(messages: readonly UserMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    if ((message.source as { kind?: unknown }).kind !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match[2]
        if (name !== undefined && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}
