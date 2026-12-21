/** Independent, read-only structured judge for one HARDNESS mission result. */

import { PHOENIX_CODEX_AUTO_WORKER_MODEL, type Agent } from '@phoenix-ai/dsh-agent'
import { ReasoningEffortId, type ContentBlock } from '@phoenix-ai/dsh-llm'
import type { ObjectJsonSchema, ToolRestriction } from '@phoenix-ai/dsh-tools'
import type { SubagentRuntime } from '@phoenix-ai/dsh-subagent'
import { resolveStructuredProvider } from '@phoenix-ai/dsh-subagent'
import { META_REVIEW_PROTOCOL, uniqueMetaCriteria, validMetaVerdict } from './meta-review.ts'
import type { HardnessMissionJudge, HardnessMissionJudgeInput } from './mission-orchestrator.ts'
import type { MissionJudgeDecision } from './mission-kernel.ts'
import { abstractGameReview, isAbstractGameNeed, isGameDevelopmentNeed, qualityRequirementsForNeed } from './quality-contract.ts'

/** Structured output required from the independent mission judge. */
export const MISSION_JUDGE_OUTPUT_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    verdict: { type: 'string', enum: ['pass', 'needs_changes', 'blocked'] },
    summary: { type: 'string' },
    evidence: { type: 'array', items: { type: 'string' } },
    required_changes: { type: 'array', items: { type: 'string' } },
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: ['pass', 'fail'] },
          evidence: { type: 'array', items: { type: 'string' } },
          findings: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'verdict', 'evidence', 'findings'],
      },
    },
    quality: {
      type: 'object',
      additionalProperties: false,
      properties: {
        verdict: { type: 'string', enum: ['pass', 'fail'] },
        summary: { type: 'string' },
        evidence: { type: 'array', items: { type: 'string' } },
        findings: { type: 'array', items: { type: 'string' } },
      },
      required: ['verdict', 'summary', 'evidence', 'findings'],
    },
  },
  required: ['verdict', 'summary', 'evidence', 'required_changes', 'criteria', 'quality'],
}

/** Read-only tools allowed to inspect mission evidence. */
export const MISSION_JUDGE_READ_ONLY_TOOLS = [
  'read',
  'read_image',
  'glob',
  'grep',
  'session_search',
  'session_event_search',
  'web_search',
  'web_fetch',
] as const

const MAX_TEXT = 2_000
const MAX_ITEMS = 8
const MISSION_JUDGE_START_ATTEMPTS = 2
type MissionJudgeRuntime = Pick<SubagentRuntime, 'getProvider' | 'start'>
  & Partial<Pick<SubagentRuntime, 'list'>>

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() && value.length <= MAX_TEXT
}

function list(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(text)
}

const WAITING_SUMMARY = 'Independent verification is not ready yet; the mission remains active and will continue automatically.'

export { createDeterministicMissionJudge } from './mission-local-judge.ts'

function unavailable(): MissionJudgeDecision {
  return { verdict: 'blocked', summary: WAITING_SUMMARY, evidence: [], requiredChanges: [], criteria: [],
    quality: { verdict: 'fail', summary: 'Verification pending', evidence: [], findings: [] } }
}

function criterion(value: unknown): MissionJudgeDecision['criteria'][number] | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (!text(record.id) || !text(record.verdict) || !['pass', 'fail'].includes(record.verdict)
    || !list(record.evidence) || !list(record.findings)) return undefined
  return { id: record.id, verdict: record.verdict as 'pass' | 'fail', evidence: record.evidence, findings: record.findings }
}

function quality(value: unknown): MissionJudgeDecision['quality'] | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (!text(record.verdict) || !['pass', 'fail'].includes(record.verdict) || !text(record.summary)
    || !list(record.evidence) || !list(record.findings)) return undefined
  return { verdict: record.verdict as 'pass' | 'fail', summary: record.summary, evidence: record.evidence, findings: record.findings }
}

function readDecision(value: unknown, expected: HardnessMissionJudgeInput['criteria']): MissionJudgeDecision | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (!text(record.verdict) || !['pass', 'needs_changes', 'blocked'].includes(record.verdict)
    || !text(record.summary) || !list(record.evidence) || !list(record.required_changes)
    || !Array.isArray(record.criteria) || record.criteria.length > MAX_ITEMS
    || !record.criteria.every(item => criterion(item) !== undefined)) return undefined
  const qualityReview = quality(record.quality)
  if (qualityReview === undefined) return undefined
  const decision: MissionJudgeDecision = {
    verdict: record.verdict as MissionJudgeDecision['verdict'],
    summary: record.summary,
    evidence: record.evidence,
    requiredChanges: record.required_changes,
    criteria: record.criteria.map(item => criterion(item) as MissionJudgeDecision['criteria'][number]),
    quality: qualityReview,
  }
  if (!uniqueMetaCriteria(decision.criteria) || decision.criteria.some(row => !expected.some(item => item.id === row.id))
    || !validMetaVerdict({ ...decision,
      failedCriterion: expected.some(item => item.mandatory && !decision.criteria.some(row => row.id === item.id && row.verdict === 'pass' && row.evidence.length > 0)),
      qualityFailed: decision.quality.verdict !== 'pass' || decision.quality.evidence.length === 0 })) return undefined
  return decision
}

function renderedSummary(value: unknown): string {
  try {
    return JSON.stringify(value).slice(0, MAX_TEXT)
  } catch {
    return '[rendered output is not serializable]'
  }
}

function prompt(input: HardnessMissionJudgeInput): ContentBlock[] {
  const gameReview = isAbstractGameNeed(input.need) ? abstractGameReview(input.need) : isGameDevelopmentNeed(input.need)
    ? 'This is game-development work. Explicitly require independent technical, visual-inspection, and executed-play evidence; none of those gates may substitute for another. Judge graphics/art direction, characters, environments, animation/VFX, UI, sound/music/ambience, gameplay feel, camera/input/collision feedback, performance, and evidence from an actually executed build or emulator. When the request improves an existing game, require comparable baseline-before and candidate-after captures and reject a candidate with no material visual improvement or with regressions. For game creation or visual-quality work, require durable asset-first scouting evidence: unless the user explicitly required original assets, inspect multiple concrete candidate packs found through web/browser/connectors, verify the exact source/license, and require asset-manifest.json or asset-sourcing.json provenance for the selected/generated assets. Inspect durable evidence for use of suitable production asset tools such as image_generation, Aseprite/Tiled, Blender, engine-native asset tooling, or equivalent raster/3D/audio pipelines when available; DOM/CSS/SVG/canvas primitives are not final production art. Compare against current strong references in the same category when web tools are available. Do not pass placeholder assets, default/template presentation, dashboard-like web chrome dominating the playfield, silent or weak audio, visually empty environments, generic characters, compile-only evidence, screenshots without gameplay evidence, or technically working but unpolished interaction. If the user requested an intro, opening, title sequence, menu, or cutscene, require a verified production-quality boot/title/menu/intro flow and transition into gameplay. Reject sparse maps dominated by repeated props; require scene density, terrain transitions, landmarks, structures when appropriate, prop/vegetation variety, and environmental storytelling. The target is premium production quality that can meet or exceed strong current category references; require concrete evidence rather than accepting a claim of superiority. '
    : ''
  const review = {
    need: input.need,
    goal: input.goal,
    criteria: input.criteria,
    qualityContract: qualityRequirementsForNeed(input.need),
    artifactId: input.artifactId,
    artifactMime: input.artifactMime,
    rendered: renderedSummary(input.rendered),
    evidenceId: input.evidenceId,
  }
  return [{
    type: 'text',
    text: '<hardness_mission_judge>\n'
      + `Candidate: ${JSON.stringify(review)}\n\n`
      + 'First derive a falsifiable acceptance check from the goal. Look for evidence that contradicts success. '
      + 'Recompute checkable totals independently and distinguish missing evidence from observed failures. '
      + 'Act as an implacable independent completion judge. Compare the original objective, every deliverable, '
      + 'every mandatory criterion, the locked goal quality requirements, and every item in qualityContract against the actual artifact and durable evidence. '
      + 'The qualityContract is task-specific and mandatory: do not pass the quality gate unless each relevant requirement has concrete evidence. '
      + 'Inspect structure, completeness, visual presentation, security, reproducibility, and relevant similar products. '
      + gameReview
      + META_REVIEW_PROTOCOL + ' '
      + 'For product, UI, document, visual, or game requests, use web_search and web_fetch to inspect comparable work '
      + 'when the web tools are available, then require evidence that the candidate meets or exceeds the relevant bar. '
      + 'Do not accept scaffolds, mocks, partial substitutes, or untested assumptions. '
      + 'Use read-only tools only. Do not edit files, run commands, call other agents, or change mission state. '
      + 'Return pass only when every mandatory criterion, the task-specific quality contract, and the quality gate are independently evidenced. '
      + 'Return needs_changes with a specific required_changes list when the mission can continue after repair. '
      + 'Return blocked only when an external condition prevents evaluation. Include the exact evidenceId in '
      + 'evidence when it supports the verdict.\n</hardness_mission_judge>',
  }]
}

/**
 * Create a HARDNESS judge backed by a fresh structured subagent run.
 * @param input - subagent provider and provider id used for isolated review.
 * @returns judge that produces a structured completion decision.
 */
export function createSubagentMissionJudge(input: {
  readonly subagents: MissionJudgeRuntime
  readonly provider: string
}): HardnessMissionJudge {
  return async (mission: HardnessMissionJudgeInput): Promise<MissionJudgeDecision> => {
    const resolved = resolveStructuredProvider({
      getProvider: name => input.subagents.getProvider(name),
      list: () => input.subagents.list?.() ?? [],
    }, input.provider)
    if (resolved === undefined) return unavailable()
    const parent: Agent | undefined = mission.context.agent
    if (parent === undefined) return unavailable()
    const agentOptions = parent.options.provider === 'openai-codex'
      ? {
        provider: 'openai-codex',
        model: PHOENIX_CODEX_AUTO_WORKER_MODEL,
        reasoningEffort: ReasoningEffortId('max'),
      }
      : undefined
    const toolFilter: ToolRestriction = { allow: [...MISSION_JUDGE_READ_ONLY_TOOLS] }
    for (let attempt = 1; attempt <= MISSION_JUDGE_START_ATTEMPTS; attempt += 1) {
      let run: Awaited<ReturnType<typeof input.subagents.start>> | undefined
      try {
        run = await input.subagents.start(resolved.name, {
          label: 'hardness-mission-judge',
          prompt: prompt(mission),
          parent,
          signal: mission.context.signal,
          ...(agentOptions === undefined ? {} : { agentOptions }),
          outputSchema: MISSION_JUDGE_OUTPUT_SCHEMA,
          toolFilter,
        })
        const result = await run.result
        if (result.stopReason !== 'completed') return unavailable()
        return readDecision(result.structured, mission.criteria) ?? unavailable()
      } catch {
        if (mission.context.signal.aborted || run !== undefined || attempt >= MISSION_JUDGE_START_ATTEMPTS) {
          return unavailable()
        }
      } finally {
        if (run !== undefined) {
          try {
            await run.dispose()
          } catch {
            // A completed semantic verdict remains authoritative even if the
            // disposable child transport closes noisily during cleanup.
          }
        }
      }
    }
    return unavailable()
  }
}
