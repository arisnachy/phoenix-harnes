import type { LocalLibraryRequest, LocalLibraryEntry, LocalLibrarySnapshot } from '../types.ts'
import { searchStrataLibrary } from './strata-library.ts'
import { validOllamaTag } from './catalog.js'

const familyPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,79})?$/u
const repoPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/u

/** Public catalog evidence is advisory; runtime GGUF metadata is authoritative.
 * @param name - Exact public catalog model identifier.
 * @param tags - Optional upstream catalog tags.
 * @returns An architecture candidate only when the catalog supplies evidence.
 */
export function catalogArchitecture(name: string, tags: readonly unknown[] = []): 'moe' | 'dense' | undefined {
  const labels = tags.filter((tag): tag is string => typeof tag === 'string').map(tag => tag.toLowerCase())
  const moe = labels.some(tag => /^(?:moe|mixture[-_ ]of[-_ ]experts|architecture:(?:moe|[a-z0-9_]+_moe))$/u.test(tag))
    || /(?:^|[\/_:.-])(?:moe|mixtral|gpt-oss)(?:$|[\/_:.-])|\d+(?:\.\d+)?b[-_]a\d+(?:\.\d+)?b(?:$|[\/_:.-])/iu.test(name)
  const dense = labels.some(tag => tag === 'dense' || tag === 'architecture:dense')
  return moe === dense ? undefined : moe ? 'moe' : 'dense'
}

/** Parse only canonical public links; never evaluate remote HTML.
 * @param html - Official public directory markup.
 * @param family - Exact family for variant listing.
 * @param exactTag - Optional exact variant to find before applying the result limit.
 * @returns Deduplicated local-family or local-variant records.
 */
export function parseOllamaLibrary(html: string, family?: string, exactTag?: string): LocalLibraryEntry[] {
  const result = new Map<string, LocalLibraryEntry>()
  for (const match of html.matchAll(/href\s*=\s*["'](?:https:\/\/ollama\.com)?\/(?:library|models)\/([^"'?#\s<>]+)["']/giu)) {
    const raw = match[1]
    if (raw === undefined) continue
    const tag = raw.replace(/%3a/giu, ':')
    if (exactTag !== undefined && tag.toLowerCase() !== exactTag.toLowerCase()) continue
    const architecture = catalogArchitecture(tag)
    const architectureFields = architecture === undefined ? {} : { architecture }
    if (family === undefined) {
      if (!familyPattern.test(tag) || tag.endsWith('/tags')) continue
      result.set(tag, { ...architectureFields, name: tag, family: tag, url: 'https://ollama.com/library/' + tag })
    } else {
      if (!tag.startsWith(family + ':') || !validOllamaTag(tag) || /(?:cloud|mlx|remote)/iu.test(tag.slice(family.length + 1))) continue
      result.set(tag, { ...architectureFields, name: tag, url: 'https://ollama.com/library/' + tag, installId: 'ollama:' + tag })
    }
    if (result.size >= 80) break
  }
  return [...result.values()]
}

/** Normalize public GGUF repositories into explicit Ollama import candidates.
 * @param value - Untrusted Hub API result.
 * @returns Public, non-gated repositories with valid names.
 */
export function parseHubLibrary(value: unknown): LocalLibraryEntry[] {
  if (!Array.isArray(value)) return []
  const entries: LocalLibraryEntry[] = []
  const candidates: readonly unknown[] = value
  for (const candidate of candidates.slice(0, 40)) {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) continue
    const row = candidate as Record<string, unknown>
    if (row.private !== false || (row.gated !== false && row.gated !== undefined)) continue
    const id: unknown = row.id ?? row.modelId
    if (typeof id !== 'string' || !repoPattern.test(id)) continue
    const tag = 'hf.co/' + id
    if (!validOllamaTag(tag)) continue
    if (!Array.isArray(row.tags) || !row.tags.includes('gguf')) continue
    const architecture = catalogArchitecture(id, row.tags)
    entries.push({ ...(architecture === undefined ? {} : { architecture }), name: id, url: 'https://huggingface.co/' + id, installId: 'ollama:' + tag,
      ...(typeof row.downloads === 'number' && Number.isSafeInteger(row.downloads) && row.downloads >= 0 ? { downloads: row.downloads } : {}),
      ...(typeof row.lastModified === 'string' && Number.isFinite(Date.parse(row.lastModified)) ? { updatedAt: row.lastModified } : {}) })
  }
  return entries
}

/** Fetch only fixed official public origins; no redirects, tokens or local data.
 * @param request - Explicit public catalog query.
 * @param fetcher - Injectable HTTP transport.
 * @returns Current directory metadata, not a compatibility certification.
 */
export async function searchLocalLibrary(request: LocalLibraryRequest, fetcher = fetch): Promise<LocalLibrarySnapshot> {
  if (typeof request.query !== 'string' || request.query.length > 100) throw new Error('Invalid model query')
  const source: unknown = request.source
  if (source === 'strata') {
    if (request.family !== undefined) throw new Error('Invalid Strata family query')
    return searchStrataLibrary(request.query)
  }
  if (source !== 'ollama' && source !== 'huggingface') throw new Error('Invalid model source')
  if (request.family !== undefined && (source !== 'ollama' || !familyPattern.test(request.family))) throw new Error('Invalid Ollama family')
  const query = request.query.trim()
  const separator = query.lastIndexOf(':')
  const exactTag = source === 'ollama' && request.family === undefined && separator > 0
    && validOllamaTag(query) && familyPattern.test(query.slice(0, separator)) ? query : undefined
  const family = exactTag === undefined ? request.family : exactTag.slice(0, separator)
  const url = source === 'huggingface' ? new URL('https://huggingface.co/api/models')
    : new URL(family === undefined ? 'https://ollama.com/search' : 'https://ollama.com/library/' + family + '/tags')
  if (source === 'huggingface') {
    url.search = new URLSearchParams({ search: query, filter: 'gguf', pipeline_tag: 'text-generation', limit: '30', full: 'true', sort: request.sort === 'recent' ? 'lastModified' : 'downloads', direction: '-1' }).toString()
  } else if (family === undefined) url.searchParams.set('q', query)
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(12000), headers: { accept: source === 'huggingface' ? 'application/json' : 'text/html' } })
  if (!response.ok || response.body === null) throw new Error(`Model directory unavailable: HTTP ${response.status}`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let body = ''
  let bytes = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.byteLength
      if (bytes > 4_000_000) throw new Error('Model directory response too large')
      body += decoder.decode(next.value, { stream: true })
    }
    body += decoder.decode()
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  const payload: unknown = source === 'huggingface' ? JSON.parse(body) : undefined
  const entries = source === 'huggingface' ? parseHubLibrary(payload) : parseOllamaLibrary(body, family, exactTag)
  return { entries, fetchedAt: new Date().toISOString() }
}
