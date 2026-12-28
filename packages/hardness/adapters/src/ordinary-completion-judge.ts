/**
 * Independent completion judge bridge for ordinary mutation tasks.
 *
 * Successful substantive mutations must first have deterministic verification.
 * The bridge then performs a bounded read-only semantic review before the turn
 * settles. A needs_changes verdict steers the original worker; the judge never
 * edits files or executes commands.
 */
import type { Context } from '@phoenix-ai/cordis'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { createUserMessage } from '@phoenix-ai/dsh-llm'
import type { UserMessage } from '@phoenix-ai/dsh-session'
import type {
  ObjectJsonSchema,
  PostToolDecision,
  ToolExecution,
  ToolExecutionResult,
  ToolRestriction,
} from '@phoenix-ai/dsh-tools'
import { resolveStructuredProvider, type SubagentRuntime } from '@phoenix-ai/dsh-subagent'
import { combineMetaVerdicts, META_REVIEW_PROTOCOL, validMetaVerdict, type MetaReviewRoute } from './meta-review.ts'
import { abstractGameReview, isAbstractGameNeed, isGameDevelopmentNeed, qualityRequirementsForNeed, requestsGameAssets } from './quality-contract.ts'
import { parseStrictOutputConstraints, verifyStrictOutputPayload } from './strict-output-postcheck.ts'

const OUTPUT_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['pass', 'needs_changes', 'blocked'] },
    summary: { type: 'string' },
    evidence: { type: 'array', items: { type: 'string' } },
    known_limitations: { type: 'array', items: { type: 'string' } },
    risk_coverage: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ambiguity: { type: 'boolean' },
        limitations: { type: 'boolean' },
        report_integrity: { type: 'boolean' },
      },
      required: ['ambiguity', 'limitations', 'report_integrity'],
    },
    required_changes: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'summary', 'evidence', 'known_limitations', 'risk_coverage', 'required_changes'],
}

const READ_ONLY_TOOLS = [
  'read',
  'read_image',
  'glob',
  'grep',
  'session_search',
  'session_event_search',
  'web_search',
  'web_fetch',
] as const

// oxlint-disable-next-line @stylistic/max-len -- Keep this matcher auditable as one regex literal.
const MUTATION = /^(?:write|edit|str_replace_editor|apply_patch|create_file|update_file|delete_file|move_file|rename_file|upload(?:_.*)?|deploy(?:_.*)?|publish(?:_.*)?)$/
const VERIFY = /^(?:verify(?:_.*)?|check(?:_.*)?|test(?:_.*)?|lint(?:_.*)?|typecheck(?:_.*)?|build(?:_.*)?|smoke(?:_.*)?)$/
const SHELL = /^(?:bash|pwsh|run_code)$/
const VISUAL_VERIFY = /^(?:read_image|read_render|screenshot|capture(?:_.*)?|browser_(?:snapshot|inspect))$/
const PLAY_VERIFY = /^(?:gameplay(?:_.*)?|playtest(?:_.*)?)$/
const GAME_EDITOR_NAMESPACE = /(?:^|__|[.:/])(?:godot|unity|unreal|blender|aseprite|tiled)(?:__|[.:/])/i
const GAMEPLAY_NAMESPACE = /(?:^|__|[.:/])gameplay(?:__|[.:/])/i
// oxlint-disable-next-line @stylistic/max-len -- Keep this matcher auditable as one regex literal.
const GAME_EDITOR_READ_ONLY = /(?:^|_)(?:get|list|read|inspect|query|search|find|status|capture|screenshot|snapshot|render|viewport|test|verify|build)(?:_|$)/i
const GAME_EDITOR_VISUAL_ACTION = /(?:^|_)(?:capture|screenshot|snapshot|render|viewport)(?:_|$)/i
const GAME_EDITOR_PLAY_ACTION = /(?:^|_)(?:play|run|start|launch|pie)(?:_|$)/i
const GAMEPLAY_VISUAL_ACTION = /(?:^|_)(?:capture|screenshot|snapshot|frame|inspect|render)(?:_|$)/i
const DIRECT_ASSET_MUTATION = /^(?:image_generation|audio_generation|generate_image|generate_audio)$/
const GAME_ASSET_DISCOVERY_OP = /^(?:web_search|web_fetch|browser_search|browser_open|browser_navigate|connector_list|connector_discover)$/
// oxlint-disable-next-line @stylistic/max-len -- Keep the asset-source matcher auditable as one regex literal.
const GAME_ASSET_DISCOVERY_TEXT = /\b(?:kenney|opengameart|itch(?:\.io)?|quaternius|poly\s+haven|ambientcg|game\s+assets?|asset(?:\s|-)?packs?|sprite(?:\s|-)?sheets?|tilesets?|pixel\s+art|rpg\s+assets?|cc0|creative\s+commons|licen[cs]e)\b/i
// oxlint-disable-next-line @stylistic/max-len -- Keep the production-asset path matcher auditable as one regex literal.
const GAME_ASSET_PATH = /(?:^|[\\/])(?:assets?|art|sprites?|tiles?|tilesets?|textures?|models?|audio|music|sfx|fonts?)[\\/][^"'\s]*\.(?:png|webp|jpe?g|gif|ase|aseprite|tmx|tres|blend1?|glb|gltf|fbx|obj|wav|ogg|mp3|flac|ttf|otf|woff2?)\b/i
const GAME_ASSET_PROVENANCE = /\b(?:asset-manifest|asset-sourcing|licenses|credits)\.(?:json|md)\b/i
const GAME_BUILD_ACTION = /\b(?:create|build|make|develop|design|implement|haz|crear|crea|construir|desarrollar|diseñar|diseña|hacer)\b/i
// oxlint-disable-next-line @stylistic/max-len -- Keep the visual-quality intent matcher auditable as one regex literal.
const GAME_VISUAL_QUALITY = /\b(?:visual|graphics?|gr[aá]fic[oa]s?|arte|art|sprites?|tilesets?|characters?|personajes?|enemig(?:o|os)|enemy|enemies|npc|world|mundo|environment|entorno|ui|hud|vfx|audio|m[uú]sica|retro|nes|snes|genesis|pixel\s*art|bonit[oa]|beautiful|quality|calidad|premium|polish|pulir|presentaci[oó]n)\b/i
// oxlint-disable-next-line @stylistic/max-len -- Keep the original-asset request matcher auditable as one regex literal.
const ORIGINAL_ASSET_REQUEST = /\b(?:original\s+(?:\w+\s+){0,3}(?:assets?|sprites?|art|backgrounds?)|arte\s+original|assets?\s+originales?|sprites?\s+originales?|desde\s+cero|from\s+scratch)\b/i
// oxlint-disable-next-line @stylistic/max-len -- Keep this matcher auditable as one regex literal.
const SHELL_VERIFY = /\b(?:vitest|pytest|unittest|jest|mocha|tsc|oxlint|eslint|ruff|mypy|cargo\s+test|go\s+test|dotnet\s+test|pnpm\s+(?:run\s+)?(?:test|check|lint|typecheck|build|verify)|npm\s+(?:run\s+)?(?:test|check|lint|build|verify)|yarn\s+(?:test|check|lint|build)|python\s+-m\s+pytest|benchmark|tracemalloc)\b/i
// oxlint-disable-next-line @stylistic/max-len -- Keep the game-runtime matcher auditable as one regex literal.
const SHELL_PLAY_VERIFY = /\b(?:retroarch|mesen|playtest|gameplay|godot(?:\.exe)?\b.*--path|unity(?:\.exe)?\b.*playmode|unreal(?:editor)?(?:\.exe)?\b.*(?:-game|pie))\b/i
// oxlint-disable-next-line @stylistic/max-len -- Keep this matcher auditable as one regex literal.
const SHELL_MUTATE = /(?:^|[\s;&|])(?:rm|mv|cp|mkdir|touch|git\s+(?:add|commit|merge|rebase|cherry-pick|reset|checkout|switch)|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item)\b|(?:>>?|\b(?:sed\s+-i|tee)\b)/i
// Game-native source, scene, model, raster and audio files must reopen completion review just like ordinary code files.
// oxlint-disable-next-line @stylistic/max-len -- Keep this matcher auditable as one regex literal.
const SUBSTANTIVE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|c|cc|cpp|h|hpp|cs|php|rb|swift|html?|css|scss|sass|less|vue|svelte|ya?ml|toml|json|gd|tscn|tres|godot|gdshader|shader|prefab|unity|anim|controller|mat|uasset|umap|blend1?|glb|gltf|fbx|obj|ase|aseprite|tmx|png|webp|jpe?g|gif|wav|ogg|mp3|flac|ttf|otf|woff2?)\b/i

// Fast ordinary work should not pay for a semantic judge after deterministic verification.
// Keep the expensive independent pass for genuinely broad/risky work, failures, and game quality gates.
// oxlint-disable-next-line @stylistic/max-len -- Keep the review-risk matcher auditable as one regex literal.
const DEEP_REVIEW_REQUEST = /\b(?:security|secure|authentication|authorization|permissions?|credentials?|secrets?|encryption|cryptograph|payments?|billing|production|deploy(?:ment)?|release|migration|database|schema|transactions?|concurren|race\s+condition|thread(?:ing)?|sandbox|kernel|scheduler|data\s+loss|destructive|seguridad|autenticaci[oó]n|autorizaci[oó]n|permisos?|credenciales?|secretos?|cifrado|pagos?|facturaci[oó]n|producci[oó]n|despliegue|migraci[oó]n|base\s+de\s+datos|transacciones?|concurrencia|p[eé]rdida\s+de\s+datos|destructiv[oa])\b/i
// oxlint-disable-next-line @stylistic/max-len -- Keep the broad-scope matcher auditable as one regex literal.
const STANDARD_REVIEW_REQUEST = /\b(?:architecture|architectural|refactor|framework|runtime|router|routing|orchestrat|multi-agent|distributed|whole\s+project|entire\s+project|across\s+the\s+project|system-wide|ci\b|merge\b|rebase\b|arquitectura|refactor|framework|runtime|router|enrutamiento|orquest|multiagente|distribuid[oa]|todo\s+el\s+proyecto|proyecto\s+completo|sistema\s+completo|fusionar|rebase)\b/i

/** Review depth for verified ordinary mutations. */
export type OrdinaryCompletionReviewMode = 'fast' | 'standard' | 'deep'

/**
 * Select the cheapest completion-review depth that preserves quality.
 * Fast routine work stops after fresh deterministic verification. Standard
 * work gets one independent semantic pass. Deep/risky work and repeated
 * failures may use the configured upper bound.
 * @param input - request facts and bounded execution history.
 * @returns review mode and maximum semantic judge passes for this generation.
 * @internal
 */
export function ordinaryCompletionReviewBudget(input: {
  readonly request: string
  readonly configuredMaxPasses: number
  readonly mutationCount: number
  readonly failureCount: number
}): { readonly mode: OrdinaryCompletionReviewMode; readonly maxPasses: number } {
  const configured = Math.max(0, Math.min(3, Math.trunc(input.configuredMaxPasses)))
  if (configured === 0) return { mode: 'fast', maxPasses: 0 }
  // A branch label alone is not a release action. Keep other risk signals intact.
  const riskText = input.request.replace(/\bmerge\s+(?:the\s+)?release\s+branch\b/giu, 'merge branch')
  if (isGameDevelopmentNeed({ description: input.request }) || DEEP_REVIEW_REQUEST.test(riskText)) {
    return { mode: 'deep', maxPasses: configured }
  }
  if (input.failureCount > 1) return { mode: 'deep', maxPasses: configured }
  if (input.failureCount === 1 || STANDARD_REVIEW_REQUEST.test(input.request) || input.mutationCount >= 8) {
    return { mode: 'standard', maxPasses: Math.min(1, configured) }
  }
  return { mode: 'fast', maxPasses: 0 }
}

/**
 * Decide whether a previous independent review should be reconsidered.
 * @param verdict - Prior independent judge decision.
 * @param completedPasses - Reviews already performed for this task.
 * @param maximumPasses - Upper bound on paid semantic review passes.
 * @returns True only after a concrete fixable finding and within the pass budget.
 */
export function independentReviewNeedsFollowup(
  verdict: 'pass' | 'needs_changes' | 'blocked',
  completedPasses: number,
  maximumPasses: number,
): boolean {
  return verdict === 'needs_changes' && completedPasses < maximumPasses
}

/** Structured outcome returned by one ordinary-task independent completion review. */
export interface OrdinaryCompletionJudgeDecision {
  readonly verdict: 'pass' | 'needs_changes' | 'blocked'
  readonly summary: string
  readonly evidence: readonly string[]
  readonly knownLimitations: readonly string[]
  readonly riskCoverage: {
    readonly ambiguity: boolean
    readonly limitations: boolean
    readonly reportIntegrity: boolean
  }
  readonly requiredChanges: readonly string[]
  /** Observed request route from the child transcript, not a claimed identity. */
  readonly servingRoute?: MetaReviewRoute
}

type JudgeRuntime = Pick<SubagentRuntime, 'getProvider' | 'start'> & Partial<Pick<SubagentRuntime, 'list'>>

interface BridgeState {
  generation: number
  verifiedGeneration: number
  technicalVerifiedGeneration: number
  visualVerifiedGeneration: number
  playVerifiedGeneration: number
  judgedGeneration: number
  judgePasses: number
  /** Only a concrete needs_changes verdict can authorize a further review of unchanged code. */
  reviewNeedsFollowup: boolean
  failureCount: number
  request: string
  mutations: string[]
  verifications: string[]
  assetDiscoveryObserved: boolean
  assetProductionObserved: boolean
  assetProvenanceObserved: boolean
  postcheckRetries: number
}

function operationName(toolName: string): string {
  const normalized = toolName.toLowerCase().replaceAll('-', '_')
  return normalized.split(/(?:__|[.:/])/).at(-1) || normalized
}

function shellMutationText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value !== null && typeof value === 'object' && 'command' in value && typeof value.command === 'string') {
    return value.command
  }
  return ''
}

function argumentText(value: unknown): string {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Top-level function/symbol input can stringify to undefined.
  try { return JSON.stringify(value) ?? 'null' } catch { return String(value) }
}

/**
 * Classify whether a tool invocation represents a substantive mutation that reopens completion review.
 * @param name - fully qualified tool name.
 * @param args - tool arguments used to detect substantive targets or shell mutations.
 * @returns true when the invocation changes a substantive artifact or game asset.
 * @internal
 */
export function isSubstantiveMutation(name: string, args: unknown): boolean {
  const normalizedName = name.toLowerCase().replaceAll('-', '_')
  const op = operationName(name)
  const text = argumentText(args)
  if (DIRECT_ASSET_MUTATION.test(op)) return true
  if (op === 'hardness_run' && isGameDevelopmentNeed(args)) return true
  if (GAME_EDITOR_NAMESPACE.test(normalizedName) && !GAME_EDITOR_READ_ONLY.test(op)) return true
  if (MUTATION.test(op)) return SUBSTANTIVE.test(text)
  return SHELL.test(op) && SHELL_MUTATE.test(shellMutationText(args)) && SUBSTANTIVE.test(text)
}

/**
 * Recognize real asset-pack discovery rather than a generic web lookup.
 * @param name - tool name.
 * @param args - tool arguments containing the search query, URL, or connector target.
 * @returns whether the call is evidence of game-asset discovery.
 * @internal
 */
export function isGameAssetDiscovery(name: string, args: unknown): boolean {
  return GAME_ASSET_DISCOVERY_OP.test(operationName(name)) && GAME_ASSET_DISCOVERY_TEXT.test(argumentText(args))
}

/**
 * Recognize creation, import, or mutation of production game assets.
 * @param name - tool name.
 * @param args - tool arguments containing the produced/imported asset.
 * @returns whether the call is evidence of real production-asset work.
 * @internal
 */
export function isGameAssetProduction(name: string, args: unknown): boolean {
  const normalizedName = name.toLowerCase().replaceAll('-', '_')
  const op = operationName(name)
  const text = argumentText(args)
  if (DIRECT_ASSET_MUTATION.test(op)) return true
  if (/(?:^|__|[.:/])(?:aseprite|tiled|blender)(?:__|[.:/])/i.test(normalizedName)
    && !GAME_EDITOR_READ_ONLY.test(op)) return true
  if (GAME_EDITOR_NAMESPACE.test(normalizedName)
    && !GAME_EDITOR_READ_ONLY.test(op)
    && /\b(?:asset|sprite|tile|texture|material|model|mesh|rig|anim|audio|sound|music|vfx|particle|shader|import)\b/i.test(op + ' ' + text)) return true
  if (MUTATION.test(op) && GAME_ASSET_PATH.test(text)) return true
  if (SHELL.test(op) && SHELL_MUTATE.test(shellMutationText(args)) && GAME_ASSET_PATH.test(text)) return true
  return false
}

/**
 * Recognize durable source/license bookkeeping for the game asset pipeline.
 * @param name - tool name.
 * @param args - tool arguments containing manifest or credits paths.
 * @returns whether provenance evidence was persisted.
 * @internal
 */
export function isGameAssetProvenanceMutation(name: string, args: unknown): boolean {
  const op = operationName(name)
  const text = argumentText(args)
  if (MUTATION.test(op)) return GAME_ASSET_PROVENANCE.test(text)
  return SHELL.test(op) && SHELL_MUTATE.test(shellMutationText(args)) && GAME_ASSET_PROVENANCE.test(text)
}

/**
 * Decide whether the original request needs the visual asset pipeline.
 * @param request - user request text.
 * @returns whether game creation or visual-quality work is explicitly in scope.
 * @internal
 */
export function needsGameAssetPipeline(request: string): boolean {
  return isGameDevelopmentNeed(request)
    && (!isAbstractGameNeed(request) || requestsGameAssets(request))
    && (GAME_BUILD_ACTION.test(request) || GAME_VISUAL_QUALITY.test(request) || requestsGameAssets(request))
}

function explicitlyRequestsOriginalAssets(request: string): boolean {
  return ORIGINAL_ASSET_REQUEST.test(request)
}

type VerificationKind = 'technical' | 'visual' | 'play'

/**
 * Classify which deterministic verification gates a tool invocation satisfies.
 * @param name - fully qualified tool name.
 * @param args - tool arguments used to recognize shell, visual, and gameplay checks.
 * @returns verification kinds proven by the invocation.
 * @internal
 */
export function verificationKinds(name: string, args: unknown): readonly VerificationKind[] {
  const normalizedName = name.toLowerCase().replaceAll('-', '_')
  const op = operationName(name)
  const argsText = argumentText(args)
  const gameEditorTool = GAME_EDITOR_NAMESPACE.test(normalizedName)
  const gameplayTool = GAMEPLAY_NAMESPACE.test(normalizedName)
  const kinds = new Set<VerificationKind>()
  if (VERIFY.test(op) || (SHELL.test(op) && SHELL_VERIFY.test(argsText))) kinds.add('technical')
  if (
    VISUAL_VERIFY.test(op)
    || (gameEditorTool && GAME_EDITOR_VISUAL_ACTION.test(op))
    || (gameplayTool && GAMEPLAY_VISUAL_ACTION.test(op))
    || (PLAY_VERIFY.test(op) && /(?:capture|screenshot|snapshot|frame|inspect)/u.test(op))
  ) kinds.add('visual')
  if (
    PLAY_VERIFY.test(op)
    || (gameEditorTool && GAME_EDITOR_PLAY_ACTION.test(op))
    || gameplayTool
    || (SHELL.test(op) && SHELL_PLAY_VERIFY.test(argsText))
  ) kinds.add('play')
  return [...kinds]
}

function requestText(message: UserMessage): string {
  return message.content
    .filter((block): block is Extract<UserMessage['content'][number], { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join(' ')
    .slice(0, 12_000)
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 4_000
}

function validList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 12 && value.every(validText)
}

function uniqueList(items: readonly string[]): string[] | undefined {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of items) {
    const key = item.replace(/\s+/gu, ' ').trim().toLocaleLowerCase()
    if (seen.has(key)) return undefined
    seen.add(key)
    result.push(item)
  }
  return result
}

function parseDecision(value: unknown): OrdinaryCompletionJudgeDecision | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const risk = record.risk_coverage
  if (!validText(record.verdict) || !['pass', 'needs_changes', 'blocked'].includes(record.verdict)
    || !validText(record.summary) || !validList(record.evidence) || !validList(record.known_limitations)
    || !validList(record.required_changes)
    || risk === null || typeof risk !== 'object' || Array.isArray(risk)) return undefined
  const riskRecord = risk as Record<string, unknown>
  if (typeof riskRecord.ambiguity !== 'boolean' || typeof riskRecord.limitations !== 'boolean'
    || typeof riskRecord.report_integrity !== 'boolean') return undefined
  const evidence = uniqueList(record.evidence)
  const knownLimitations = uniqueList(record.known_limitations)
  const requiredChanges = uniqueList(record.required_changes)
  if (evidence === undefined || knownLimitations === undefined || requiredChanges === undefined) return undefined
  if (!validMetaVerdict({ verdict: record.verdict as OrdinaryCompletionJudgeDecision['verdict'], evidence, requiredChanges })) return undefined
  if (record.verdict === 'pass' && (!riskRecord.ambiguity || !riskRecord.limitations || !riskRecord.report_integrity)) return undefined
  return {
    verdict: record.verdict as OrdinaryCompletionJudgeDecision['verdict'],
    summary: record.summary,
    evidence,
    knownLimitations,
    riskCoverage: {
      ambiguity: riskRecord.ambiguity,
      limitations: riskRecord.limitations,
      reportIntegrity: riskRecord.report_integrity,
    },
    requiredChanges,
  }
}

/**
 * Run one fresh read-only semantic completion review.
 * @param input - judge runtime, provider, parent task, evidence summary, and cancellation signal.
 * @returns validated independent verdict; malformed or unavailable review fails closed as blocked.
 */
export async function reviewOrdinaryCompletion(input: {
  readonly subagents: JudgeRuntime
  readonly provider: string
  readonly parent: Agent
  readonly request: string
  readonly mutations: readonly string[]
  readonly verifications: readonly string[]
  readonly signal: AbortSignal
  readonly route?: MetaReviewRoute
}): Promise<OrdinaryCompletionJudgeDecision> {
  const resolved = resolveStructuredProvider({
    getProvider: name => input.subagents.getProvider(name),
    list: () => input.subagents.list?.() ?? [],
  }, input.provider)
  if (resolved === undefined || (input.route !== undefined && resolved.provider.inheritsParentContext !== false)) {
    return {
      verdict: 'blocked', summary: 'Independent completion judge is unavailable.', evidence: [],
      knownLimitations: [], riskCoverage: { ambiguity: false, limitations: false, reportIntegrity: false }, requiredChanges: [],
    }
  }

  const toolFilter: ToolRestriction = { allow: [...READ_ONLY_TOOLS] }
  const taskQuality = qualityRequirementsForNeed({ description: input.request })
  const gameReview = isAbstractGameNeed(input.request) ? abstractGameReview(input.request) : isGameDevelopmentNeed(input.request)
    ? 'This is game-development work. Require three independent evidence gates from the current mutation generation: technical build/test/check evidence, visual capture inspected with read_image/screenshot, and executed gameplay/playtest evidence. A build cannot satisfy the visual or play gate; a screenshot cannot satisfy the play gate; a gameplay tool call cannot replace close visual inspection. Require actual evidence for graphics/art direction, character quality, environment quality, animation/VFX, UI, music/ambience/SFX and mix, gameplay feel, camera/input/collision feedback, and performance from an executed build or emulator. When improving an existing game, require a baseline capture of the current build and a comparable after capture; visible regressions or no material improvement fail when the request is to make it better. Compare with strong current category references when web tools are available. Inspect the latest gameplay frame with read_image when available and explicitly judge the player plus representative enemy and NPC/interactive actors at normal gameplay scale and close enough to see sprite/model detail. For requests that create or materially improve game visuals, require durable evidence that asset-first scouting actually happened through web_search, browser, or connectors with concrete candidate packs and source/license comparison, unless the user explicitly required original assets. Also require durable evidence for use of production asset tools such as image_generation backend=auto, Aseprite/Tiled, Blender, engine-native asset pipelines, or an equivalent real raster/3D/audio workflow when available, plus asset-manifest.json or asset-sourcing.json provenance. DOM/CSS/SVG/canvas primitives are not a substitute for final character or environment art. Do not pass any final actor rendered as a rectangle, box, circle, capsule, emoji, text glyph, single flat block, default mannequin, primitive mesh, or collision/debug shape unless the user explicitly requested an abstract/minimalist art direction and the evidence shows that choice is intentional and polished. For 2D/pixel art require role-readable silhouettes, coherent palette/pixel density/scale, clean transparency, and animation-state coverage appropriate to the role: locomotion in every relevant direction plus attack/telegraph, hurt, death, or interaction states where applicable. Do not pass placeholders, default/template assets, silent or temporary audio, empty environments, generic characters, screenshot-only evidence, compile-only evidence, or technically functional but visibly unpolished gameplay. When the request includes an intro, opening, title sequence, menu, or cutscene, require evidence of a production-quality boot/title/menu/intro flow and a real transition into gameplay. Treat sparse repeated-prop maps as incomplete: require scene density, terrain transitions, landmarks, structures where appropriate, prop and vegetation variety, and environmental storytelling. '
    : ''
  let run: Awaited<ReturnType<JudgeRuntime['start']>> | undefined
  try {
    // Preserve an explicit user cancellation rather than funding another independent run.
    input.signal.throwIfAborted()
    run = await input.subagents.start(resolved.name, {
      label: 'ordinary-completion-judge',
      parent: input.parent,
      signal: input.signal,
      outputSchema: OUTPUT_SCHEMA,
      toolFilter,
      ...(input.route === undefined ? {} : { agentOptions: { provider: input.route.provider, model: input.route.model } }),
      prompt: [{
        type: 'text',
        text: '<phoenix_ordinary_completion_judge>\n'
          + 'Original request: ' + JSON.stringify(input.request) + '\n'
          + 'Observed mutation tools: ' + JSON.stringify(input.mutations) + '\n'
          + 'Observed verification tools: ' + JSON.stringify(input.verifications) + '\n'
          + 'Task quality contract: ' + JSON.stringify(taskQuality) + '\n\n'
          + 'Act as a fresh, read-only completion judge. Inspect the actual changed artifact and durable session evidence. '
          + 'Optimize for quality first, then latency, then token cost: reuse concrete supplied evidence, inspect only material uncovered risks, do not repeat passing checks or initiate unrelated work, and return concise non-duplicated findings. '
          + gameReview
          + META_REVIEW_PROTOCOL + ' '
          + 'First derive an immutable literal checklist from the original request. Every explicitly named library, API, CLI flag, function name, format, wording, limit, and required behavior is mandatory and may not disappear during review. '
          + 'Map every explicit mandatory requirement to concrete evidence; passing tests are evidence, not blanket proof. Audit material assertions for expected-value provenance: '
          + 'an expected result must come from the specification, a reference implementation/standard, a mathematical or metamorphic invariant, or an independent fixture. '
          + 'If a test copied or derived its expected value from the implementation under test, treat it as circular and insufficient even when green. '
          + 'For parsers, regexes, iterators, scanners, strings, and loop-driven input processing, explicitly inspect applicable empty/single/boundary cases, Unicode outside the BMP, '
          + 'zero-length or zero-progress iterations, first/last iteration off-by-one behavior, malformed inputs, and exact error positions. When a trustworthy oracle exists, prefer differential generated/fuzz cases; otherwise require property/metamorphic checks. '
          + 'For public errors/exceptions verify the observable type and every required message field, identifier, collection, or diagnostic detail. '
          + 'When scale, large cardinality, performance, latency, depth, concurrency, or memory matters, require evidence that checks growth/resource behavior and inspect for avoidable superlinear time or space. '
          + 'Apply a universal risk pass before deciding completion: actively search for ambiguous representations or implicit conventions; vary realistic input, environment, and state when applicable; and generate plausible failure classes that were not suggested by the worker. '
          + 'Do not infer "no known limitations" from green tests. An empty known_limitations list requires concrete evidence that plausible limitation classes were considered, tested, or explicitly bounded. '
          + 'Cross-check the closing facts, counts, statuses, and limitation statements so the final report has one canonical result with no duplicate or contradictory claims. Set every risk_coverage flag only after performing that check. '
          + 'Check the real user/production entrypoint and relevant boundary/failure cases. Do not edit files or run commands. '
          + 'Return pass only with concrete evidence for all material requirements and all three risk_coverage checks true. Return needs_changes with a precise repair list for fixable gaps; blocked only for an external evaluation blocker.\n'
          + '</phoenix_ordinary_completion_judge>',
      }],
    })
    const result = await run.result
    if (result.stopReason !== 'completed') {
      return {
        verdict: 'blocked', summary: 'Independent completion judge did not complete.', evidence: [],
        knownLimitations: [], riskCoverage: { ambiguity: false, limitations: false, reportIntegrity: false }, requiredChanges: [],
      }
    }
    const parsed = parseDecision(result.structured)
    const served = run.localAgent?.session.events.findLast(event => event.type === 'assistant/message')
    const source = served?.type === 'assistant/message' ? served.data.message.source : undefined
    const servingRoute = typeof source?.provider === 'string' && typeof source.model === 'string'
      ? { provider: source.provider, model: source.model } : undefined
    if (parsed !== undefined && (input.route === undefined
      || (servingRoute?.provider === input.route.provider && servingRoute.model === input.route.model))) {
      return { ...parsed, ...(servingRoute === undefined ? {} : { servingRoute }) }
    }
    return {
      verdict: 'blocked', summary: 'Independent completion judge returned invalid evidence.', evidence: [],
      knownLimitations: [], riskCoverage: { ambiguity: false, limitations: false, reportIntegrity: false }, requiredChanges: [],
    }
  } catch {
    return {
      verdict: 'blocked', summary: 'Independent completion judge failed.', evidence: [],
      knownLimitations: [], riskCoverage: { ambiguity: false, limitations: false, reportIntegrity: false }, requiredChanges: [],
    }
  } finally {
    if (run !== undefined) { try { await run.dispose() } catch { /* preserve completed evidence */ } }
  }
}

function isJudgeInfrastructureBlock(decision: OrdinaryCompletionJudgeDecision): boolean {
  if (decision.verdict !== 'blocked') return false
  return /^Independent completion judge (?:is unavailable|did not complete|failed)\.?$/i
    .test(decision.summary.trim())
}

function judgeNotice(decision: OrdinaryCompletionJudgeDecision): UserMessage {
  const repairs = decision.requiredChanges.length > 0
    ? ' Required changes: ' + decision.requiredChanges.map((item, index) => `${index + 1}. ${item}`).join(' ')
    : ''
  return createUserMessage({
    content: [{
      type: 'text',
      text: decision.verdict === 'needs_changes'
        ? 'Independent completion review found fixable gaps. Do not present the task as complete yet.' + repairs
        : 'Independent completion review could not verify completion: ' + decision.summary
          + ' Continue with the cheapest deterministic inspection/verification that resolves the blocker; do not claim completion without evidence.',
    }],
    source: { kind: 'plugin', plugin: 'ordinary-completion-judge', form: 'notice', summary: 'independent completion review' },
  })
}

/**
 * Install bounded independent review for verified substantive ordinary mutations.
 * @param ctx - scoped Cordis context whose agent/tool events are observed.
 * @param input - structured subagent runtime, provider route, and review-pass bound.
 * @returns disposer that removes every bridge listener.
 */
export function installOrdinaryCompletionJudgeBridge(
  ctx: Context,
  input: {
    readonly subagents: JudgeRuntime
    readonly provider: string
    readonly maxPasses?: number
    readonly alternativeRoute?: (primary: MetaReviewRoute, signal: AbortSignal) => Promise<MetaReviewRoute | undefined> },
): () => void {
  const maxPasses = input.maxPasses ?? 2
  const states = new WeakMap<Agent, BridgeState>()
  const disposers: (() => void)[] = []

  disposers.push(ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    if (message.source.kind !== 'user') return
    states.set(agent, {
      generation: 0,
      verifiedGeneration: 0,
      technicalVerifiedGeneration: 0,
      visualVerifiedGeneration: 0,
      playVerifiedGeneration: 0,
      judgedGeneration: 0,
      judgePasses: 0,
      reviewNeedsFollowup: false,
      failureCount: 0,
      request: requestText(message),
      mutations: [],
      verifications: [],
      assetDiscoveryObserved: false,
      assetProductionObserved: false,
      assetProvenanceObserved: false,
      postcheckRetries: 0,
    })
  }))

  disposers.push(ctx.on('tools/post-execute', async (
    exec: ToolExecution,
    result: Readonly<ToolExecutionResult>,
    next,
  ): Promise<PostToolDecision> => {
    const downstream = await next()
    if (exec.agent === undefined || downstream.kind === 'block') return downstream
    const state = states.get(exec.agent)
    if (state === undefined) return downstream

    if (result.isError) {
      if (isSubstantiveMutation(exec.name, exec.arguments) || verificationKinds(exec.name, exec.arguments).length > 0) {
        state.failureCount += 1
      }
      return downstream
    }

    if (needsGameAssetPipeline(state.request)) {
      if (isGameAssetDiscovery(exec.name, exec.arguments)) {
        state.assetDiscoveryObserved = true
        // Discovery can satisfy a deterministic blocker without mutating the artifact.
        // Reopen the same generation so the semantic judge still runs before completion.
        if (state.judgedGeneration === state.generation && state.reviewNeedsFollowup) {
          state.judgedGeneration = 0
          state.reviewNeedsFollowup = false
        }
      }
      if (isGameAssetProduction(exec.name, exec.arguments)) state.assetProductionObserved = true
      if (isGameAssetProvenanceMutation(exec.name, exec.arguments)) state.assetProvenanceObserved = true
    }

    if (isSubstantiveMutation(exec.name, exec.arguments)) {
      state.reviewNeedsFollowup = false
      state.generation += 1
      state.mutations.push(operationName(exec.name))
      state.mutations = state.mutations.slice(-12)
    } else if (state.generation > 0) {
      const kinds = verificationKinds(exec.name, exec.arguments)
      if (kinds.length > 0) {
        state.verifiedGeneration = state.generation
        if (kinds.includes('technical')) state.technicalVerifiedGeneration = state.generation
        if (kinds.includes('visual')) state.visualVerifiedGeneration = state.generation
        if (kinds.includes('play')) state.playVerifiedGeneration = state.generation
        // Verification of an unchanged artifact is not a new candidate.
        // Only a substantive mutation increments generation and permits a
        // new paid review. Otherwise repeatedly running pytest after a
        // needs_changes verdict can spend another judge pass with no fix.
        state.verifications.push(kinds.join('+') + ':' + operationName(exec.name) + ':' + argumentText(exec.arguments).slice(0, 260))
        state.verifications = state.verifications.slice(-12)
      }
    }
    return downstream
  }))

  disposers.push(ctx.on('agent/response-review', async ({ agent }, next) => {
    const state = states.get(agent)
    const constraints = state === undefined ? undefined : parseStrictOutputConstraints(state.request)
    if (state === undefined || constraints === undefined) return next()
    return (text) => {
      const postcheck = verifyStrictOutputPayload(text, constraints)
      if (postcheck.ok) return undefined
      if (state.postcheckRetries >= 2 || !postcheck.microRetryPrompt) {
        throw Error('No se pudo verificar la respuesta solicitada después de dos correcciones.')
      }
      state.postcheckRetries += 1
      return createUserMessage({
        content: [{ type: 'text', text: 'La respuesta anterior no superó la validación del formato solicitado. '
          + 'Revisa la petición original y devuelve una respuesta completa que satisfaga sus restricciones explícitas. '
          + 'No incluyas metadatos ni describas la validación.' }],
        source: { kind: 'plugin', plugin: 'ordinary-completion-judge', form: 'notice', summary: 'deterministic strict output postcheck' },
      })
    }
  }))
  disposers.push(ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (signal.aborted) return
    const state = states.get(agent)
    if (state === undefined) return
    if (state.generation === 0) return
    if (isGameDevelopmentNeed({ description: state.request })) {
      const missing: string[] = []
      if (needsGameAssetPipeline(state.request)) {
        if (!explicitlyRequestsOriginalAssets(state.request) && !state.assetDiscoveryObserved) {
          missing.push('licensed asset-pack discovery with web_search/browser/connector evidence')
        }
        if (!state.assetProductionObserved) {
          missing.push('real production asset import/generation instead of DOM/CSS/canvas primitives')
        }
        if (!state.assetProvenanceObserved) {
          missing.push('asset-manifest.json or asset-sourcing.json provenance/license evidence')
        }
      }
      if (state.technicalVerifiedGeneration !== state.generation) missing.push('technical build/test/check evidence')
      if (state.visualVerifiedGeneration !== state.generation) missing.push('visual capture plus read_image/screenshot inspection')
      if (state.playVerifiedGeneration !== state.generation) missing.push('executed gameplay/playtest evidence')
      if (missing.length > 0 && state.judgedGeneration !== state.generation) {
        state.judgedGeneration = state.generation
        agent.steer(createUserMessage({
          content: [{
            type: 'text',
            text: 'Game completion requires an asset-production pipeline plus three independent evidence gates after the latest mutation. Missing: ' + missing.join('; ') + '. For visual game work, search and compare real licensed asset packs before drawing substitutes unless the user explicitly requires original assets; then import or generate real production assets and persist asset-manifest.json or asset-sourcing.json. A build/test cannot satisfy visual or play evidence, and a screenshot cannot substitute for actually playing the game. Run the current build/emulator, capture and inspect a fresh gameplay frame, and verify the player plus representative enemy and NPC/interactive actors. Primitive boxes/rectangles/capsules/debug shapes, dashboard-style placeholder UI, or unanimated provisional actors must be replaced before completion.',
          }],
          source: { kind: 'plugin', plugin: 'ordinary-completion-judge', form: 'notice', summary: 'game technical visual play verification required' },
        }))
        return
      }
    }
    if (state.verifiedGeneration !== state.generation || state.judgedGeneration === state.generation) return
    const reviewBudget = ordinaryCompletionReviewBudget({
      request: state.request,
      configuredMaxPasses: maxPasses,
      mutationCount: state.mutations.length,
      failureCount: state.failureCount,
    })
    if (reviewBudget.maxPasses === 0 || state.judgePasses >= reviewBudget.maxPasses) return

    state.judgePasses += 1
    let decision = await reviewOrdinaryCompletion({
      subagents: input.subagents,
      provider: input.provider,
      parent: agent,
      request: state.request,
      mutations: state.mutations,
      verifications: state.verifications,
      signal,
    })
    if (signal.aborted) return
    // Independent second opinion uses an existing pass slot, never an unbounded additional review.
    if (decision.verdict === 'pass' && decision.servingRoute !== undefined && reviewBudget.mode === 'deep'
      && state.judgePasses < reviewBudget.maxPasses && input.alternativeRoute !== undefined) {
      const route = await input.alternativeRoute(decision.servingRoute, signal).catch(() => undefined)
      if (signal.aborted) return
      if (route !== undefined && (route.provider !== decision.servingRoute.provider || route.model !== decision.servingRoute.model)) {
        state.judgePasses += 1
        const second = await reviewOrdinaryCompletion({ subagents: input.subagents, provider: input.provider,
          parent: agent, request: state.request, mutations: state.mutations, verifications: state.verifications, signal, route })
        if (signal.aborted) return
        const verdict = combineMetaVerdicts(decision.verdict, second.verdict)
        if (verdict !== 'pass') decision = second.verdict === 'blocked'
          ? { ...second, summary: 'Collective META review could not verify the configured independent route; do not claim two-model agreement.' }
          : second
      }
    }
    state.judgedGeneration = state.generation
    state.reviewNeedsFollowup = independentReviewNeedsFollowup(decision.verdict, state.judgePasses, reviewBudget.maxPasses)
    if (decision.verdict === 'needs_changes'
      || (decision.verdict === 'blocked' && !isJudgeInfrastructureBlock(decision))) {
      agent.steer(judgeNotice(decision))
    }
  }))

  disposers.push(ctx.on('agent/disposed', ({ agent }) => {
    states.delete(agent)
  }))

  return () => {
    for (let index = disposers.length - 1; index >= 0; index--) disposers[index]?.()
  }
}
