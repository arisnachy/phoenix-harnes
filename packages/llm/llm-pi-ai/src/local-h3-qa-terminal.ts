/** Read the durable tool result for this human request, not model text or scene arguments. */
export function localH3RequestHasTerminalQa(
  events: readonly { readonly type: string; readonly data: unknown }[],
  callId: string,
): boolean {
  const record = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
  const videoCalls = new Map<string, number>()
  const stoppedRequests = new Set<number>()
  let request = 0
  for (const event of events) {
    const data = record(event.data)
    if (event.type === 'user/message' && record(data?.source)?.kind === 'user') request++
    if (event.type === 'tool/call' && data?.name === 'local_video_generation' && typeof data.callId === 'string') {
      videoCalls.set(data.callId, request)
    }
    if (event.type === 'tool/result' && record(data?.error)?.code === 'PHOENIX_H3_QA_TERMINAL') {
      const source = record(record(data?.message)?.source)
      if (source?.kind !== 'tool' || typeof source.callId !== 'string' || source.callId === callId) continue
      const owner = videoCalls.get(source.callId)
      if (owner !== undefined) stoppedRequests.add(owner)
    }
  }
  const owner = videoCalls.get(callId)
  return owner !== undefined && stoppedRequests.has(owner)
}
