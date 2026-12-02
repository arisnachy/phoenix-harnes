/** Explicit opt-in localhost NVIDIA service clients. No automatic network or cloud fallback. */
type Request = typeof fetch
export type ServiceKind = 'retriever' | 'dynamo' | 'tensorrt' | 'cuopt'

function localOrigin(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Use an explicit loopback service origin')
  return url.origin
}

const probes: Record<ServiceKind, string> = {
  retriever: '/v1/health/ready', dynamo: '/health', tensorrt: '/v1/models', cuopt: '/cuopt/health',
}

export async function probeNvidiaService(kind: ServiceKind, origin: string, request: Request = fetch) {
  const start = Date.now()
  try {
    const response = await request(localOrigin(origin) + probes[kind], { signal: AbortSignal.timeout(10_000), redirect: 'error' })
    await response.body?.cancel()
    return { kind, reachable: response.ok, status: response.status, elapsedMs: Date.now() - start }
  } catch {
    return { kind, reachable: false, status: null, elapsedMs: Date.now() - start }
  }
}

export interface RerankInput { model: string; query: string; passages: string[] }

export async function rerankNvidia(origin: string, input: RerankInput, request: Request = fetch) {
  if (typeof input.model !== 'string' || !input.model || input.model.length > 256
    || typeof input.query !== 'string' || !input.query || input.query.length > 16_000
    || !Array.isArray(input.passages) || !input.passages.length || input.passages.length > 64
    || input.passages.some(passage => typeof passage !== 'string' || passage.length > 16_000)) throw new Error('Invalid bounded reranking request')
  const response = await request(localOrigin(origin) + '/v1/ranking', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ model: input.model, query: { text: input.query }, passages: input.passages.map(text => ({ text })), truncate: 'NONE' }),
  })
  if (!response.ok) { await response.body?.cancel(); throw new Error('Retriever rejected ranking request') }
  const data = await response.json() as { rankings?: Array<{ index: number; logit: number }> }
  if (!Array.isArray(data.rankings) || data.rankings.length !== input.passages.length
    || data.rankings.some(row => !row || !Number.isInteger(row.index) || row.index < 0 || row.index >= input.passages.length || !Number.isFinite(row.logit))
    || new Set(data.rankings.map(row => row.index)).size !== input.passages.length) throw new Error('Invalid ranking response')
  return [...data.rankings].sort((left, right) => right.logit - left.logit).map(({ index, logit }) => ({ index, logit }))
}
