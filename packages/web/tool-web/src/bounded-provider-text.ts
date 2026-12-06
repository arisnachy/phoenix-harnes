async function readProviderText(response: Response, maxBytes: number, sizeError: string): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let received = 0
  let text = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) return text + decoder.decode()
      received += chunk.value.byteLength
      if (received > maxBytes) {
        // Do not wait for a remote or custom stream to acknowledge cancellation.
        void reader.cancel().catch(() => {})
        throw new Error(sizeError)
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * Request bounded UTF-8 text from a provider without retaining an oversized body.
 * @param request - HTTP adapter.
 * @param url - Fixed provider URL assembled by the caller.
 * @param maxBytes - Maximum retained response bytes.
 * @param httpPrefix - Existing diagnostic prefix for HTTP failure.
 * @param sizeError - Diagnostic for a body exceeding the cap.
 * @param signal - Optional caller cancellation.
 * @returns Provider text on successful HTTP status.
 */
export async function fetchBoundedProviderText(
  request: typeof fetch, url: string, maxBytes: number, httpPrefix: string, sizeError: string, signal?: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(20_000)
  const response = await request(url, {
    headers: { Accept: 'application/json' },
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new Error(httpPrefix + String(response.status))
  }
  return readProviderText(response, maxBytes, sizeError)
}
