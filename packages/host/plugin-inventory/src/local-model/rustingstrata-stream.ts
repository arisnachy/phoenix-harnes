const maxObservationBytes = 65_536

function visibleChoice(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('choices' in value) || !Array.isArray(value.choices)) return false
  return value.choices.some((choice: unknown) => {
    if (typeof choice !== 'object' || choice === null || !('delta' in choice)) return false
    const delta = choice.delta
    return typeof delta === 'object' && delta !== null && 'content' in delta
      && typeof delta.content === 'string' && delta.content.trim().length > 0
  })
}

/** Observe only the first visible answer delta; never retain or alter the relayed stream.
 * @returns A bounded observer accepting one raw SSE chunk at a time.
 */
export function createRustingAnswerObserver(): (chunk: Uint8Array) => boolean {
  const decoder = new TextDecoder()
  let pending = ''
  let done = false
  return (chunk) => {
    if (done) return false
    if (chunk.byteLength > maxObservationBytes || pending.length > maxObservationBytes - chunk.byteLength) {
      done = true
      pending = ''
      return false
    }
    pending += decoder.decode(chunk, { stream: true })
    const lines = pending.split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) {
      const match = /^data:[ \t]*(.*)\r?$/u.exec(line)
      const data = match?.[1]
      if (data === undefined || data === '[DONE]') continue
      try {
        if (visibleChoice(JSON.parse(data) as unknown)) {
          done = true
          pending = ''
          return true
        }
      } catch { /* A gateway comment or malformed event is not an answer. */ }
    }
    return false
  }
}
