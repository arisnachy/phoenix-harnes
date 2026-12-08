import type { CognitiveMemoryHit, CognitiveMemoryRecord } from '@phoenix-ai/dsh-session-learning'

const origin = 'http://127.0.0.1:11434'
const maxCandidates = 16
type Row = Record<string, unknown>

function object(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : {}
}

async function read(path: string, signal: AbortSignal, fetcher: typeof fetch, body?: Row): Promise<Row> {
  const response = await fetcher(origin + path, {
    redirect: 'error', signal,
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok || response.body === null) throw new Error('Local embedding service unavailable')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 2 * 1024 * 1024) throw new Error('Embedding response too large')
      text += decoder.decode(part.value, { stream: true })
    }
    text += decoder.decode()
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  return object(JSON.parse(text) as unknown)
}

function exactDigest(payload: Row, model: string): string | undefined {
  const rows: unknown = payload['models']
  if (!Array.isArray(rows)) return undefined
  const row = (rows as unknown[]).map(object).find(item => item['name'] === model || item['model'] === model)
  if (row === undefined || row['remote_host'] || row['remote_model']) return undefined
  const digest = row['digest']
  return typeof digest === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/u.test(digest) ? digest : undefined
}

function cosine(left: readonly number[], right: readonly number[]): number {
  let dot = 0
  let a = 0
  let b = 0
  for (let index = 0; index < left.length; index++) {
    const x = left[index] ?? 0
    const y = right[index] ?? 0
    dot += x * y; a += x * x; b += y * y
  }
  return a > 0 && b > 0 ? dot / Math.sqrt(a * b) : 0
}

function vectors(value: unknown, count: number): number[][] | undefined {
  if (!Array.isArray(value) || value.length !== count) return undefined
  const result: number[][] = []
  for (const raw of value as unknown[]) {
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 4096
      || (result.length > 0 && raw.length !== result[0]?.length)) return undefined
    const vector: unknown[] = raw
    if (!vector.every((item): item is number => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= 1e6)) return undefined
    result.push(vector)
  }
  return result
}

/** Bounded semantic recall candidates from the current owning session only.
 * @param records - Canonical records already filtered by the calling policy.
 * @param sessionId - Owning conversation.
 * @param now - Reference time.
 * @returns Current bounded candidate summaries, never raw transcripts.
 */
export function localSemanticCandidates(records: readonly CognitiveMemoryRecord[], sessionId: string, now = Date.now()): CognitiveMemoryRecord[] {
  return records.filter(record => record.sessionId === sessionId && record.status === 'active'
    && (record.validUntil === undefined || record.validUntil > now)
    && record.layers.includes('semantic') && !record.layers.includes('procedural')
    && (record.kind === 'fact' || record.kind === 'decision' || record.kind === 'preference')
    && record.summary.trim().length > 0 && record.summary.length <= 2048)
    .sort((left, right) => right.lastObservedAt - left.lastObservedAt).slice(0, maxCandidates)
}

/** Optional semantic fallback. Exact resident local model, no new install,
 * no raw transcript, no persistent vectors, no cloud endpoint or redirects.
 * @param model - Explicitly configured embedding model with exact tag.
 * @param query - Explicit memory search text.
 * @param candidates - Bounded current-session records.
 * @param signal - Caller cancellation.
 * @param fetcher - Injectable loopback transport.
 * @returns Advisory similarity hits or an empty result on any failure.
 */
export async function localSemanticRecall(model: string, query: string, candidates: readonly CognitiveMemoryRecord[],
  signal: AbortSignal, fetcher = fetch): Promise<CognitiveMemoryHit[]> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/u.test(model)
    || /cloud|remote/iu.test(model) || query.trim() === '' || query.length > 1024
    || candidates.length === 0 || candidates.length > maxCandidates || signal.aborted) return []
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
  try {
    const [installed, running] = await Promise.all([read('/api/tags', deadline, fetcher), read('/api/ps', deadline, fetcher)])
    const digest = exactDigest(installed, model)
    if (digest === undefined || digest !== exactDigest(running, model)) return []
    const info = await read('/api/show', deadline, fetcher, { model })
    if (info['remote_host'] || info['remote_model'] || !Array.isArray(info['capabilities']) || !info['capabilities'].includes('embedding')) return []
    const result = await read('/api/embed', deadline, fetcher, { model, input: [query, ...candidates.map(record => record.summary)], truncate: false })
    if (result['model'] !== model) return []
    const embeddings = vectors(result['embeddings'], candidates.length + 1)
    if (embeddings === undefined || digest !== exactDigest(await read('/api/ps', deadline, fetcher), model) || deadline.aborted) return []
    const needle = embeddings[0]
    if (needle === undefined) return []
    return candidates.flatMap((record, index) => {
      const vector = embeddings[index + 1]
      const similarity = vector === undefined ? 0 : cosine(needle, vector)
      return similarity >= 0.65 ? [{ record, score: similarity, reasons: ['local-semantic-similarity:advisory'] }] : []
    }).sort((left, right) => right.score - left.score)
  } catch { return [] }
}
