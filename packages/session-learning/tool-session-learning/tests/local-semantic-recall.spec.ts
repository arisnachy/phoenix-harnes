import { describe, expect, it, vi } from 'vitest'
import type { CognitiveMemoryRecord } from '@phoenix-ai/dsh-session-learning'
import { localSemanticCandidates, localSemanticRecall } from '../src/local-semantic-recall.ts'

const tag = 'embeddinggemma:latest'
const digest = 'a'.repeat(64)
function record(id: string, sessionId = 'owner', status = 'active', validUntil?: number): CognitiveMemoryRecord {
  return { id, sessionId, status, validUntil, kind: 'fact', layers: ['semantic'], summary: id,
    lastObservedAt: 100, content: 'RAW PRIVATE CONTENT' } as unknown as CognitiveMemoryRecord
}

describe('local semantic recall', () => {
  it('scopes candidates to active current-session semantic records', () => {
    expect(localSemanticCandidates([record('a'), record('b', 'other'), record('c', 'owner', 'forgotten'),
      record('d', 'owner', 'superseded'), record('e', 'owner', 'active', 10)], 'owner', 20).map(row => row.id)).toEqual(['a'])
    expect(localSemanticCandidates(Array.from({ length: 30 }, (_, index) => record(String(index))), 'owner')).toHaveLength(16)
  })
  it('uses a fixed loopback batch, summaries only, no truncation, and advisory similarity', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const path = String(url)
      if (path.endsWith('/api/show')) return Response.json({ capabilities: ['embedding'] })
      if (path.endsWith('/api/embed')) return Response.json({ model: tag, embeddings: [[1, 0], [1, 0], [0, 1]] })
      return Response.json({ models: [{ name: tag, digest }] })
    })
    const result = await localSemanticRecall(tag, 'query', [record('a'), record('b')], new AbortController().signal, fetcher)
    expect(result.map(hit => hit.record.id)).toEqual(['a'])
    expect(result[0]?.reasons).toEqual(['local-semantic-similarity:advisory'])
    expect(fetcher.mock.calls.every(([url, init]) => String(url).startsWith('http://127.0.0.1:11434/') && init?.redirect === 'error')).toBe(true)
    const embed = fetcher.mock.calls.find(([url]) => String(url).endsWith('/api/embed'))
    expect(embed?.[1]?.body).toBe(JSON.stringify({ model: tag, input: ['query', 'a', 'b'], truncate: false }))
  })
  it('does not use cloud tags or cold models and fails safely on invalid output', async () => {
    const signal = new AbortController().signal
    const missing = vi.fn(async () => Response.json({ models: [] }))
    expect(await localSemanticRecall('model:cloud', 'q', [record('a')], signal, missing)).toEqual([])
    expect(missing).not.toHaveBeenCalled()
    expect(await localSemanticRecall(tag, 'q', [record('a')], signal, missing)).toEqual([])
    expect(missing).toHaveBeenCalledTimes(2)
    const malformed = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/api/show')) return Response.json({ capabilities: ['embedding'] })
      if (String(url).endsWith('/api/embed')) return Response.json({ model: tag, embeddings: [[1, 0], [1, 0, 0]] })
      return Response.json({ models: [{ name: tag, digest }] })
    })
    expect(await localSemanticRecall(tag, 'q', [record('a')], signal, malformed)).toEqual([])
  })
})
