import type { Session } from '@phoenix-ai/dsh-session'

const probes = new Set(['tool_search', 'skill_search', 'system_runtime_inspect', 'local_image_status', 'local_video_status'])

/** Recover only verified, actionable schema selections from a completed call. */
function selectedSchemas(event: Extract<Session['events'][number], { type: 'tool/result' }>): readonly string[] | undefined {
  const block = event.data.message.content?.[0]
  if (event.data.error || block?.isError || block?.content.length !== 1 || block.content[0]?.type !== 'text') return undefined
  try {
    const value = JSON.parse(block.content[0].text) as { selected?: unknown; tools?: unknown }
    if (typeof value.selected !== 'number' || value.selected <= 0 || !Array.isArray(value.tools)) return undefined
    const names = value.tools.filter((tool: { requiresExact?: unknown }) => tool?.requiresExact !== true)
      .map((tool: { name?: unknown }) => tool?.name).filter((name): name is string => typeof name === 'string')
    return names.length === value.selected ? names : undefined
  } catch { return undefined }
}

/** Did a real discovery receipt select this schema in the current request? */
export function selectedEarlierInStep(events: Session['events'], turn: number, step: number, name: string): boolean {
  const receipts = new Set<string>()
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type === 'step/start' || event?.type === 'turn/start') break
    if (event?.type === 'tool/result' && event.data.turn === turn && event.data.step === step
      && selectedSchemas(event)?.includes(name)) receipts.add(event.data.message.source.callId)
    if (event?.type === 'tool/call' && event.data.turn === turn && event.data.step === step
      && event.data.name === 'tool_search' && receipts.has(event.data.callId)) return true
  }
  return false
}
/** Detect a denied call followed by discovery churn. Never authorize or replay an action. */
export function stalledDiscovery(events: Session['events'], turn: number): string | undefined {
  const denied = new Set<string>()
  const receipts = new Map<string, readonly string[]>()
  const recovered = new Set<string>()
  const steps = new Set<number>()
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event?.type === 'user/message' && event.data.source.kind === 'user') break
    if (event?.type === 'turn/start') break
    if (event?.type !== 'tool/result' && event?.type !== 'tool/call') continue
    if (event.data.turn !== turn) break
    if (event.type === 'tool/result') {
      if (event.data.error?.code === 'TOOL_NOT_OFFERED') denied.add(event.data.message.source.callId)
      const selected = selectedSchemas(event)
      if (selected) receipts.set(event.data.message.source.callId, selected)
      continue
    }
    const { name, callId, step } = event.data
    if (denied.has(callId)) {
      if (steps.size >= 3 && !recovered.has(name)) return name
    } else if (!probes.has(name)) return undefined
    else if (name === 'tool_search') for (const selected of receipts.get(callId) ?? []) recovered.add(selected)
    steps.add(step)
  }
  return undefined
}

/** Keep alternative actions when the denied tool is still unavailable. */
export function offeredRecovery<T extends { readonly name: string }>(tools: readonly T[], stalled: string): T[] {
  const target = tools.filter(tool => tool.name === stalled)
  return target.length ? target : tools.filter(tool => tool.name !== 'tool_search')
}

/** Two identical single-tool exact lookups or three successive discovery steps selected the same real schemas, but no
 * action used them. Restrict only another discovery for the next decision;
 * a real action, novel selection, uncertainty or new human turn resets it. */
export function repeatedSelectedDiscovery(events: Session['events'], turn: number): readonly string[] | undefined {
  const receipts = new Map<string, readonly string[] | undefined>()
  const steps = new Map<number, Set<string>>()
  let exact: string | undefined
  let count = 0
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event?.type === 'turn/start' || (event?.type === 'user/message' && event.data.source.kind === 'user')) break
    if (event?.type !== 'tool/result' && event?.type !== 'tool/call') continue
    if (event.data.turn !== turn) break
    if (event.type === 'tool/result') {
      receipts.set(event.data.message.source.callId, selectedSchemas(event))
      continue
    }
    const { name, callId, step } = event.data
    if (steps.size === 2 && !steps.has(step) && count === 2 && exact) return [exact]
    if (name !== 'tool_search') break
    if (!steps.has(step) && steps.size === 3) break
    const selected = receipts.get(callId)
    if (!selected?.length) return undefined
    let lookup: string | undefined
    if (selected.length === 1 && selected[0] && selected[0] !== 'tool_search') {
      try {
        const args: unknown = JSON.parse(event.data.arguments)
        if (args && typeof args === 'object' && 'query' in args && args.query === selected[0]
          && Object.keys(args).length === 1) lookup = selected[0]
      } catch { /* Other searches require three matching receipts. */ }
    }
    exact = count === 0 || exact === lookup ? lookup : undefined
    count++
    const batch = steps.get(step) ?? new Set<string>()
    for (const tool of selected) batch.add(tool)
    steps.set(step, batch)
  }
  if (steps.size === 2 && count === 2 && exact) return [exact]
  if (steps.size !== 3) return undefined
  const selections = [...steps.values()].map(batch => [...batch].sort())
  const first = selections[0]
  if (!first || !selections.every(batch => JSON.stringify(batch) === JSON.stringify(first))) return undefined
  return first
}
