import type { Session } from '@phoenix-ai/dsh-session'

const probes = new Set(['tool_search', 'skill_search', 'system_runtime_inspect', 'local_image_status', 'local_video_status'])

/** Detect a denied call followed by discovery churn. Never authorize or replay an action. */
export function stalledDiscovery(events: Session['events'], turn: number): string | undefined {
  const denied = new Set<string>()
  const steps = new Set<number>()
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event?.type === 'user/message' && event.data.source.kind === 'user') break
    if (event?.type === 'turn/start') break
    if (event?.type !== 'tool/result' && event?.type !== 'tool/call') continue
    if (event.data.turn !== turn) break
    if (event.type === 'tool/result') {
      if (event.data.error?.code === 'TOOL_NOT_OFFERED') denied.add(event.data.message.source.callId)
      continue
    }
    const { name, callId, step } = event.data
    if (denied.has(callId)) {
      if (steps.size >= 3) return name
    } else if (!probes.has(name)) return undefined
    steps.add(step)
  }
  return undefined
}
