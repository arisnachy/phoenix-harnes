import { performance } from 'node:perf_hooks'
import type { PhoenixLocalBenchmark } from '../types.js'
import type { LocalModelRuntimeSnapshot } from './types.js'
import { PHOENIX_LOCAL_PROXY_BASE_URL, PHOENIX_LOCAL_PROXY_AUTHORIZATION, PHOENIX_LOCAL_MODEL_HEADER, PHOENIX_LOCAL_RUNNING_ONLY_HEADER } from './proxy.js'

/** Execute one fixed, local-only probe through the same inference admission queue.
 * @param snapshot - Current Host-owned lifecycle state.
 * @param modelId - Model identity selected by the operator.
 * @param fetcher - Injectable transport for deterministic tests.
 * @returns End-to-end latency and reported output usage, never a decode-only rate.
 */
export async function benchmarkRunningLocal(snapshot: LocalModelRuntimeSnapshot, modelId: string,
  fetcher: typeof fetch = fetch): Promise<PhoenixLocalBenchmark> {
  if (snapshot.phase !== 'running' || snapshot.mode === 'off' || snapshot.selectedModelId !== modelId) {
    return { modelId, status: 'not-running' }
  }
  const started = performance.now()
  try {
    const response = await fetcher(PHOENIX_LOCAL_PROXY_BASE_URL + '/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { authorization: PHOENIX_LOCAL_PROXY_AUTHORIZATION, 'content-type': 'application/json',
        [PHOENIX_LOCAL_MODEL_HEADER]: modelId, [PHOENIX_LOCAL_RUNNING_ONLY_HEADER]: '1' },
      body: JSON.stringify({ model: 'phoenix-local', stream: false, temperature: 0, max_tokens: 64,
        messages: [{ role: 'user', content: 'Explain why the sky appears blue in two short sentences.' }] }),
    })
    if (response.status === 409) { await response.body?.cancel(); return { modelId, status: 'not-running' } }
    if (!response.ok || response.body === null) { await response.body?.cancel(); return { modelId, status: 'failed' } }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let bytes = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 262144) { await reader.cancel(); return { modelId, status: 'failed' } }
        text += decoder.decode(value, { stream: true })
      }
      text += decoder.decode()
    } finally { reader.releaseLock() }
    const data = JSON.parse(text) as { choices?: { message?: { content?: unknown } }[]; usage?: { completion_tokens?: unknown } }
    const content = data.choices?.[0]?.message?.content
    const visibleOutput = typeof content === 'string' && content.trim().length > 0
    const count = data.usage?.completion_tokens
    return { modelId, status: visibleOutput ? 'completed' : 'failed', elapsedMs: Math.round(performance.now() - started),
      visibleOutput, ...(typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? { outputTokens: count } : {}) }
  } catch { return { modelId, status: 'failed' } }
}
