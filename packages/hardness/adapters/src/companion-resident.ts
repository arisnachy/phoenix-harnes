import type { HardnessService } from '@phoenix-ai/dsh-hardness'
import { freemem, totalmem } from 'node:os'
import { createHash } from 'node:crypto'
import type { ProactivityEngine, ProactivityTask, ProactivityExecution, ProactivityExecutionResult } from './proactivity-engine.ts'
import type { ProactivityAttentionItem } from './proactivity-runtime.ts'
import { discoverFinixImprovement, parseFinixImprovement, type FinixImprovement } from './finix-improvement-discovery.ts'

const TITLE = 'Finix · vigilancia residente'
const PERIOD_MS = 30 * 60 * 1000
const INSTRUCTION = 'Inspect local runtime evidence, assess recurring failures and report one useful next action. No model calls or external changes.'

/** One durable system task; user cancellation/pausing is respected across restarts.
 * @param engine - Durable scheduler.
 * @param now - Observation clock.
 */
export async function ensureFinixResident(engine: Pick<ProactivityEngine, 'list' | 'create'>, now = new Date()): Promise<void> {
  const tasks = await engine.list({ now })
  if (tasks.some(task => task.executionPolicy === 'companion-resident')) return
  await engine.create({ title: TITLE, instruction: INSTRUCTION, runAt: now.toISOString(),
    createdBy: 'system', recurrence: { kind: 'interval', everyMs: PERIOD_MS },
    catchUp: 'latest', delivery: 'work', executionPolicy: 'companion-resident', attentionMode: 'off' })
}

/** Aggregate resident observation without private task contents. */
export interface FinixObservation {
  readonly identity: 'finix'
  readonly tools: number
  readonly capabilities: number
  readonly degraded: number
  readonly failed: number
  readonly repeated: number
  readonly due: number
  readonly running: number
  readonly memory: 'normal' | 'pressure' | 'unknown'
  readonly next: 'diagnose' | 'resources' | 'review-due' | 'verify' | 'observe'
  readonly improvement?: FinixImprovement
}

/** Aggregated evidence only: no task content, secrets, private session IDs or external calls.
 * @param tasks - Durable task records.
 * @param hardness - Capability registry.
 * @param registeredTools - Number of registered tools.
 * @param now - Observation clock.
 * @param memory - Available and total system memory in bytes.
 * @returns Aggregate observation and prioritized action.
 */
export function observeFinix(tasks: readonly ProactivityTask[], hardness: Pick<HardnessService, 'snapshot'>,
  registeredTools: number, now: Date, memory = { free: freemem(), total: totalmem() }): FinixObservation {
  const visible = tasks.filter(task => task.executionPolicy !== 'companion-resident')
  // The durable ledger remains intact. Only recent, actionable failures compete for a notice.
  const nowMs = now.getTime()
  const actionable = (row: ProactivityTask['history'][number]): boolean => {
    const age = nowMs - Date.parse(row.finishedAt)
    return row.status === 'failed' && Number.isFinite(age) && age >= 0 && age <= 2 * PERIOD_MS
      && !/^(?:Finix \[LOCAL_ABORTED\]|(?:private proactive work|condition watch) ended with (?:aborted|cancelled|canceled))(?:\s|$)/iu.test(row.error ?? '')
  }
  const recentFailures = visible.filter((task) => {
    const latest = task.history.at(-1)
    return task.status === 'failed' && latest !== undefined && actionable(latest)
  })
  const failed = recentFailures.length
  const repeated = recentFailures.filter(task => task.history.slice(-3).filter(actionable).length >= 2).length
  // Recent resident decisions survive a host restart; one noisy category cannot monopolize the feed.
  const recentActions = new Set<string>()
  const recentImprovements = new Set<string>()
  for (const task of tasks) {
    if (task.executionPolicy !== 'companion-resident' || task.createdBy !== 'system') continue
    for (const row of task.history.slice(-8)) {
      const age = nowMs - Date.parse(row.finishedAt)
      if (row.status !== 'completed' || row.summary === undefined || !Number.isFinite(age) || age < 0 || age >= 4 * PERIOD_MS) continue
      try {
        const snapshot = JSON.parse(row.summary) as Partial<FinixObservation> | null
        if (snapshot?.identity === 'finix' && typeof snapshot.next === 'string') {
          recentActions.add(snapshot.next)
          const prior = snapshot.next === 'verify' ? parseFinixImprovement(snapshot.improvement) : undefined
          if (prior) recentImprovements.add(prior.revision)
        }
      } catch { /* An unreadable historical summary is not an observation. */ }
    }
  }
  const due = visible.filter(task => task.status === 'scheduled' && Date.parse(task.nextRunAt) <= now.getTime()).length
  const running = visible.filter(task => task.status === 'running').length
  const snapshot = hardness.snapshot()
  const descriptors = snapshot.capabilities
  const improvement = discoverFinixImprovement(snapshot, recentImprovements)
  const degraded = descriptors.filter(item => item.status === 'broken' || item.status === 'quarantined').length
  const memoryState = !Number.isFinite(memory.total) || !Number.isFinite(memory.free) || memory.total <= 0 || memory.free < 0
    ? 'unknown' : memory.free / memory.total < .10 ? 'pressure' : 'normal'
  let next: FinixObservation['next'] = 'observe'
  if (memoryState === 'pressure' && !recentActions.has('resources')) next = 'resources'
  else if (failed > 0 && !recentActions.has('diagnose')) next = 'diagnose'
  else if (improvement !== undefined || degraded > 0 && !recentActions.has('verify')) next = 'verify'
  else if (due > 0 && !recentActions.has('review-due')) next = 'review-due'
  return { identity: 'finix', tools: registeredTools, capabilities: descriptors.length, degraded,
    failed, repeated, due, running, memory: memoryState, next, ...(improvement ? { improvement } : {}) }
}

/** Runs in the existing durable scheduler, including when no chat agent exists.
 * @param input - Scheduled execution.
 * @param engine - Durable scheduler.
 * @param hardness - Capability registry.
 * @param registeredTools - Number of registered tools.
 * @param now - Observation clock.
 * @returns Serialized aggregate observation.
 * @param memory - Aggregate free and total memory for the resident observation.
 */
export function executeFinixResident(input: ProactivityExecution, engine: Pick<ProactivityEngine, 'peek'>,
  hardness: Pick<HardnessService, 'snapshot'>, registeredTools: number, now = new Date(),
  memory = { free: freemem(), total: totalmem() }): ProactivityExecutionResult {
  if (input.task.createdBy !== 'system' || input.task.executionPolicy !== 'companion-resident' || input.phase !== 'deliver') {
    throw new Error('invalid Finix resident execution')
  }
  return { summary: JSON.stringify(observeFinix(engine.peek({ now }), hardness, registeredTools, now, memory)) }
}

/** Read the latest valid resident observation.
 * @param tasks - Durable task records.
 * @param now - Observation clock.
 * @returns Fresh observation with its task and timestamp, if present.
 */
export function latestFinixObservation(
  tasks: readonly ProactivityTask[], now = new Date(),
): { task: ProactivityTask; observation: FinixObservation; at: string } | undefined {
  const task = tasks.find(item => item.executionPolicy === 'companion-resident' && item.createdBy === 'system'
    && (item.status === 'scheduled' || item.status === 'running'))
  if (task === undefined) return undefined
  const row = task.history.at(-1)
  if (row?.status !== 'completed' || row.summary === undefined || now.getTime() - Date.parse(row.finishedAt) > 2 * PERIOD_MS) return undefined
  try {
    const parsed: unknown = JSON.parse(row.summary)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const v = parsed as Partial<FinixObservation>
    if (v.identity !== 'finix' || !['diagnose', 'resources', 'review-due', 'verify', 'observe'].includes(v.next ?? '')
      || !['normal', 'pressure', 'unknown'].includes(v.memory ?? '')
      || ![v.tools, v.capabilities, v.degraded, v.failed, v.repeated, v.due, v.running].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) return undefined
    const { improvement: rawImprovement, ...fields } = v
    const improvement = parseFinixImprovement(rawImprovement)
    return { task, observation: { ...fields, ...(improvement ? { improvement } : {}) } as FinixObservation, at: row.finishedAt }
  } catch { return undefined }
}

/** A stable receipt suppresses repeated unchanged findings; observations with no action stay quiet.
 * @param tasks - Durable task records.
 * @param now - Observation clock.
 * @returns Actionable resident attention items.
 */
export function finixAttention(tasks: readonly ProactivityTask[], now = new Date()): ProactivityAttentionItem[] {
  const latest = latestFinixObservation(tasks, now)
  if (latest === undefined) return []
  const { task, observation: o, at } = latest
  if (o.next === 'observe') return []
  const details = {
    diagnose: `Detecté ${o.failed} tareas fallidas recientes (${o.repeated} con fallos repetidos). Propongo revisar su causa con Kira.`,
    resources: 'La memoria libre del sistema es inferior al 10%. Propongo revisar el consumo antes de iniciar más trabajo.',
    'review-due': `Hay ${o.due} tareas vencidas aún programadas. Propongo comprobar el planificador.`,
    verify: `Encontré ${o.degraded} capacidades declaradas rotas o en cuarentena. Propongo verificar antes de utilizarlas.`,
  }
  const candidate = o.next === 'verify' ? o.improvement : undefined
  const diagnosis = candidate?.investigation
  const findings = diagnosis?.outcome === 'structural-blocker'
    ? `${diagnosis.missing} ausentes, ${diagnosis.unverified} no verificadas, ${diagnosis.cycles} ciclos de dependencias`
      + (diagnosis.bounded ? '' : ' (límite de inspección alcanzado)')
    : candidate ? `${candidate.unresolvedCases} casos fallidos pendientes de reproducción` : ''
  const detail = candidate
    ? `Detecté que ${candidate.capability} requiere revisión: ${findings}. `
      + 'Preparar una prueba aislada, comparar con la versión base y revisar antes de aplicar.'
    : details[o.next]
  return [{ id: task.id + ':finix-finding', revision: candidate?.revision ?? createHash('sha256').update(detail).digest('hex'),
    taskId: task.id, kind: o.next === 'diagnose' ? 'failure' : 'result', title: 'Finix · revisión del sistema',
    detail, at, score: o.next === 'diagnose' ? 155 : 105 }]
}
