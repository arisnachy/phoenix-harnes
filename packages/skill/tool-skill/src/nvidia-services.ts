/** Explicit opt-in localhost NVIDIA service clients. No automatic network or cloud fallback. */
type Request = typeof fetch
/** Supported local NVIDIA service roles. */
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

/** Probe a configured local service.
 * @param kind - Service role.
 * @param origin - Owner-configured loopback origin.
 * @param request - HTTP transport.
 * @returns Reachability observation, not proof of execution.
 */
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

/** Bounded query and candidate passages for semantic reranking. */
export interface RerankInput { model: string; query: string; passages: string[] }

/** Rank existing candidate passages through the local service.
 * @param origin - Owner-configured loopback origin.
 * @param input - Query and candidate passages.
 * @param request - HTTP transport.
 * @returns Ranked passage indexes and scores.
 */
export async function rerankNvidia(origin: string, input: RerankInput, request: Request = fetch) {
  if (typeof input.model !== 'string' || !input.model || input.model.length > 256
    || typeof input.query !== 'string' || !input.query || input.query.length > 16_000
    || !Array.isArray(input.passages) || !input.passages.length || input.passages.length > 64
    || input.passages.some(passage => typeof passage !== 'string' || passage.length > 16_000)) throw new Error('Invalid bounded reranking request')
  const response = await request(localOrigin(origin) + '/v1/ranking', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ model: input.model, query: { text: input.query },
      passages: input.passages.map(text => ({ text })), truncate: 'NONE' }),
  })
  if (!response.ok) { await response.body?.cancel(); throw new Error('Retriever rejected ranking request') }
  const data = await response.json() as { rankings?: Array<{ index: number; logit: number } | null> }
  if (!Array.isArray(data.rankings) || data.rankings.length !== input.passages.length
    || data.rankings.some(row => !row || !Number.isInteger(row.index)
      || row.index < 0 || row.index >= input.passages.length || !Number.isFinite(row.logit))
    || new Set(data.rankings.map(row => row?.index)).size !== input.passages.length) throw new Error('Invalid ranking response')
  return data.rankings.filter((row): row is { index: number; logit: number } => row !== null).sort((left, right) => right.logit - left.logit).map(({ index, logit }) => ({ index, logit }))
}

async function requestObject(
  origin: string, path: string, request: Request, body?: unknown, timeout = 30_000,
): Promise<Record<string, unknown>> {
  const response = await request(localOrigin(origin) + path, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', 'CLIENT-VERSION': 'custom' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) { await response.body?.cancel(); throw new Error('NVIDIA service request failed') }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty NVIDIA response')
  let size = 0
  const decoder = new TextDecoder()
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 4 * 1024 * 1024) throw new Error('NVIDIA response too large')
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  const data: unknown = JSON.parse(text)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid NVIDIA response')
  return data as Record<string, unknown>
}

/** Perform bounded nonstreaming inference on a configured local service.
 * @param origin - Owner-configured loopback origin.
 * @param input - Inference request.
 * @param request - HTTP transport.
 * @returns Text and completion status.
 */
export async function nvidiaChat(origin: string, input: unknown, request: Request = fetch) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid inference input')
  const { model, prompt, maxTokens = 256 } = input as { model?: unknown; prompt?: unknown; maxTokens?: unknown }
  if (typeof model !== 'string' || !model || model.length > 256 || typeof prompt !== 'string' || !prompt || prompt.length > 32000
    || typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 2048) throw new Error('Invalid inference input')
  const data = await requestObject(origin, '/v1/chat/completions', request, {
    model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, stream: false,
  }, 60_000)
  const choices = data.choices as Array<{ message?: { content?: unknown }; finish_reason?: unknown }> | undefined
  const choice = Array.isArray(choices) ? choices[0] : undefined
  if (typeof choice?.message?.content !== 'string') throw new Error('No valid inference result')
  return { content: choice.message.content, complete: choice.finish_reason === 'stop' }
}

/** Submit an operator-authorized optimization problem.
 * @param origin - Owner-configured loopback origin.
 * @param input - Problem data.
 * @param request - HTTP transport.
 * @returns Request identifier, not a solution.
 */
export async function submitCuopt(origin: string, input: unknown, request: Request = fetch) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid optimization input')
  const data = await requestObject(origin, '/cuopt/request', request, input)
  if (typeof data.reqId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/u.test(data.reqId)) throw new Error('Invalid cuOpt request ID')
  return { requestId: data.reqId }
}

/** Read one solver response.
 * @param origin - Owner-configured loopback origin.
 * @param id - Previously returned request identifier.
 * @param request - HTTP transport.
 * @returns Solver response and confirmed status.
 */
export async function readCuoptSolution(origin: string, id: string, request: Request = fetch) {
  if (!/^[a-zA-Z0-9-]{1,100}$/u.test(id)) throw new Error('Invalid cuOpt request ID')
  const data = await requestObject(origin, '/cuopt/solution/' + id, request)
  const response = data.response as { solver_response?: { status?: unknown } } | undefined
  const state = response?.solver_response?.status === 0 ? 'solved'
    : response?.solver_response === undefined ? 'unconfirmed' : 'solver-not-successful'
  return { state, result: data }
}
