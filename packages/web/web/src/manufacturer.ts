/** Pure bounded Wikidata organization and P856 metadata parsing. No network or website authority. */
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const bounded = (value: unknown, cap: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= cap
  && !/[\r\n\u0000<>]/u.test(value)

function exactName(value: unknown, name: string): boolean {
  return bounded(value, 240) && value.normalize('NFKC').trim().toLowerCase() === name.normalize('NFKC').trim().toLowerCase()
}

/** Match one exact declared organization.
 * @param payload - Untrusted response from the structured public search.
 * @param manufacturer - Exact manufacturer name to match.
 * @returns One unique candidate entity identifier, or undefined.
 */
export function organizationId(payload: unknown, manufacturer: string): string | undefined {
  if (!record(payload) || payload.success !== 1 || !Array.isArray(payload.search)) return undefined
  const ids = new Set<string>()
  const rows: unknown[] = payload.search
  for (const row of rows.slice(0, 8)) {
    if (!record(row) || !bounded(row.id, 17) || !/^Q[1-9]\d{0,15}$/u.test(row.id)
      || !bounded(row.label, 240) || !bounded(row.description, 500) || !record(row.match)
      || typeof row.match.language !== 'string' || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,3}$/iu.test(row.match.language)
      || !exactName(row.match.text, manufacturer)) continue
    const exact = row.match.type === 'label' && exactName(row.label, manufacturer)
      || row.match.type === 'alias' && Array.isArray(row.aliases) && row.aliases.slice(0, 16).some(alias => exactName(alias, manufacturer))
    if (exact && /\b(?:manufacturer|company|corporation|enterprise|business|fabricante|empresa|compania|corporacion)\b/u
      .test(row.description.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())) ids.add(row.id)
  }
  return ids.size === 1 ? [...ids][0] : undefined
}

/** Admit only a syntactically safe public HTTPS candidate; DNS and robots checks remain governed by ctx.web.fetch.
 * @param raw - Untrusted candidate website value.
 * @returns A parsed syntactically admissible HTTPS URL, or undefined.
 */
export function candidateUrl(raw: unknown): URL | undefined {
  if (!bounded(raw, 500)) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.search) return undefined
    const hostname = url.hostname
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(hostname) || /^\d+(?:\.\d+)+$/u.test(hostname)
      || /(?:^|\.)(?:localhost|local|internal|lan)$/u.test(hostname)) return undefined
    return url
  } catch { return undefined }
}

/** Select one current candidate website statement.
 * @param payload - Untrusted public entity claims response.
 * @param entity - Exact selected entity identifier.
 * @returns A unique candidate website URL, or undefined.
 */
export function websiteClaim(payload: unknown, entity: string): URL | undefined {
  if (!record(payload) || payload.success !== 1 || !record(payload.claims) || !Array.isArray(payload.claims.P856)) return undefined
  const rows: unknown[] = payload.claims.P856
  if (rows.length > 16) return undefined
  const statements = rows.filter(record)
  if (statements.length !== rows.length || statements.some(row => !bounded(row.id, 120) || !row.id.startsWith(entity + '$'))) return undefined
  const preferred = statements.filter(row => row.rank === 'preferred')
  const chosen = preferred.length > 0 ? preferred : statements.filter(row => row.rank === 'normal')
  const urls = new Map<string, URL>()
  for (const row of chosen) {
    if ((record(row.qualifiers) && ('P582' in row.qualifiers || 'P580' in row.qualifiers)) || !record(row.mainsnak)
      || row.mainsnak.snaktype !== 'value' || row.mainsnak.property !== 'P856' || row.mainsnak.datatype !== 'url'
      || !record(row.mainsnak.datavalue) || row.mainsnak.datavalue.type !== 'string') return undefined
    const url = candidateUrl(row.mainsnak.datavalue.value)
    if (url === undefined) return undefined
    urls.set(url.href, url)
  }
  return urls.size === 1 ? [...urls.values()][0] : undefined
}
