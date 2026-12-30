import type { SessionEvent, SessionHeader, SessionId } from '@phoenix-ai/dsh-session'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Recheck the authoritative log, never infer consent from a cold projection or a fork. */
export function pendingLiveDelivery(meta: SessionHeader, events: readonly SessionEvent[], now: number): boolean {
  if (meta.cwd === undefined || meta.origin === 'subagent'
    || (meta.parentSession !== undefined && meta.seedLength === undefined)) return false
  const local = events.filter(event => event.seq >= (meta.seedLength ?? 0))
  const goal = local.findLast(event => (event.type as string) === 'goal/change')
  const data: unknown = goal?.data
  if (!record(data) || data.operation === 'clear' || !record(data.goal)
    || data.goal.phase !== 'active' || typeof data.goal.id !== 'string') return false
  const goalId = data.goal.id
  const last = local.findLast(event => (event.type as string) === 'hardness/delivery')
  const delivery: unknown = last?.data
  if (!last || !record(delivery) || delivery.goalId !== goalId || delivery.closed !== false
    || typeof delivery.deadline !== 'number' || !Number.isSafeInteger(delivery.deadline)
    || delivery.deadline <= now || typeof delivery.id !== 'string') return false
  const first = local.findIndex((event) => {
    const payload: unknown = event.data
    return (event.type as string) === 'hardness/delivery' && record(payload) && payload.id === delivery.id
  })
  const before = local.slice(0, first)
  const turn = before.findLastIndex(event => event.type === 'turn/start')
  if (turn < 0) return false
  const current = before.slice(turn + 1)
  const human = current.findLastIndex(event => event.type === 'user/message' && event.data.source.kind === 'user')
  if (human < 0 || current.some(event => event.type === 'turn/end')) return false
  const created = current.slice(human + 1).some((event) => {
    const payload: unknown = event.data
    return (event.type as string) === 'goal/change' && record(payload) && payload.operation === 'create'
      && record(payload.goal) && payload.goal.id === goalId && payload.goal.phase === 'active'
  })
  if (!created) return false
  return !local.some(event => event.seq > last.seq && event.type === 'turn/end'
    && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'user' && event.data.steering !== true)
}

interface RecoveryDeps {
  snapshots(): Promise<readonly { header: SessionHeader; revision: string }[]>
  inspect(id: SessionId): Promise<{ meta: SessionHeader; events: readonly SessionEvent[] }>
  hasActiveGoal?(id: SessionId): Promise<boolean | undefined>
  resume(id: SessionId): Promise<boolean>
  isLive(id: SessionId): boolean
  isDeleting(id: SessionId): boolean
  now(): number
  onError(id: SessionId, error: unknown): void
  signal: AbortSignal
}

/** One serial, revision-aware scan. Only explicit active deliveries can acquire an agent lease. */
export async function recoverColdDeliveries(deps: RecoveryDeps, negative: Map<SessionId, string>): Promise<void> {
  deps.signal.throwIfAborted()
  const rows = await deps.snapshots()
  const ids = new Set(rows.map(row => row.header.id))
  for (const id of negative.keys()) if (!ids.has(id)) negative.delete(id)
  for (const { header, revision } of rows) {
    deps.signal.throwIfAborted()
    const id = header.id
    if (!header.cwd || header.origin === 'subagent' || deps.isLive(id) || deps.isDeleting(id)
      || negative.get(id) === revision) continue
    try {
      // The optional hint is current (coldSnapshot refolds the durable tail).
      // A stale cached listing is not a valid negative authorization decision.
      if (await deps.hasActiveGoal?.(id) === false) {
        negative.set(id, revision)
        continue
      }
      const { meta, events } = await deps.inspect(id)
      deps.signal.throwIfAborted()
      if (!pendingLiveDelivery(meta, events, deps.now())) {
        negative.set(id, revision)
        continue
      }
      if (!deps.isLive(id) && !deps.isDeleting(id)) {
        // The shared resolver serializes concurrent user and background cold resumes.
        // On failure keep the candidate eligible for the next bounded sweep.
        await deps.resume(id)
      }
    } catch (error: unknown) {
      deps.signal.throwIfAborted()
      deps.onError(id, error)
    }
  }
}
