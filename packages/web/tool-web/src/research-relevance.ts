import { headlinesOnly } from '@phoenix-ai/dsh-web'
/**
 * Shared topic and geography screening for PHOENIX research, regardless of subject.
 * Deterministic evidence triage: this is NOT factual verification or a model answer.
 */
import { definitionSearchCode, filterSearchConstraints, preciseSearchAnchors, selectSearchLeads, type WebSearchSource } from '@phoenix-ai/dsh-web'

const STOP = new Set((
  'que cual cuales como cuando donde quien quienes porque sobre entre para desde hasta antes despues'
  + ' sera seran habra hubo pueden podria proximo proximos durante segun ante acerca aquello'
  + ' datos informacion informacion estudio estudios investigaciones buscar busqueda investigar'
  + ' fuente fuentes evidencia resultados pronostico tendencia semana semanal mensual anual'
  + ' ultimamente ultimo ultimos ultimas noticia noticias actual actualizacion reciente'
  + ' de en la el y o vs versus contra frente los las una uno unos unas del por con sin al desde esta este estos estas esos aquellas'
  + ' son fue han ha haya tener tiene tienen casos caso numero cifras cantidad reporte'
  + ' the and for from when what which why how about latest with into after before where'
  + ' study data sources report reports research updated current year years does have been'
  + ' united republic republica dominicana dominican country pais world mundo global'
).split(/\s+/u))

/**
 * Canonicalize search text without confusing Spanish and English accents.
 * @param value - Untrusted search text.
 * @returns Normalized comparison string.
 */
export function normalizeResearchText(value: string): string {
  // Decode consecutive UTF-8 bytes together and before accent/case folding.
  // A partial or invalid sequence remains untrusted literal text.
  const decoded = value.replace(/(?:%[0-9a-f]{2})+/giu, (match) => {
    try { return decodeURIComponent(match) } catch { return match }
  })
  return decoded.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
    .replace(/[_./?&+=:-]/gu, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/gu, ' ').trim()
}

/**
 * Extract meaningful words while retaining the user's specific subject.
 * @param question - Original question.
 * @returns Deduplicated keywords suitable for a bounded query.
 */
export function researchFocus(question: string): string[] {
  const normalized = normalizeResearchText(question)
  const tokens = normalized.match(/[\p{L}\p{N}]{2,}/gu) ?? []
  // Chinese text typically has no spaces; overlapping bigrams retain topical
  // overlap without discarding the entire question as non-Latin characters.
  const terms = tokens.flatMap(token =>
    /[\p{Script=Han}]{3,}/u.test(token)
      ? Array.from({ length: Math.min(10, token.length - 1) }, (_, i) => token.slice(i, i + 2))
      : [token])
  return [...new Set(terms.filter(token => !STOP.has(token) && !/^\d{4}$/u.test(token)))].slice(0, 12)
}

/**
 * Rewrite verbose questions to short, traceable topic-preserving search terms.
 * @param question - Original question.
 * @returns Concise query with named subject and geography retained.
 */
export function conciseResearchQuery(question: string): string {
  const terms = researchFocus(question)
  const years = [...question.matchAll(/\b(?:19|20)\d{2}\b/gu)].map(match => match[0]).slice(0, 2)
  const location = detectGeography(question)
  const named = /\b[A-ZÁÉÍÓÚ][\p{L}-]{2,}\s+(?:II|III|IV|VI|VII|VIII|IX|X)\b/u.exec(question)
  const anchors = preciseSearchAnchors(question).map(anchor => '"' + anchor + '"')
  const words = [...anchors, ...(named ? ['"' + named[0] + '"'] : []), ...terms.slice(0, 7), ...years]
  const result = [...new Set([...words, ...(location ? [location.preferred] : [])])].join(' ').trim()
  return result || question.trim().slice(0, 180)
}

type Geography = { aliases: readonly string[]; preferred: string; officialTld?: string }
const GEOGRAPHY: readonly Geography[] = [
  { aliases: ['republica dominicana', 'dominican republic'], preferred: 'República Dominicana', officialTld: '.gob.do' },
  { aliases: ['estados unidos', 'united states', 'united states of america'], preferred: 'United States', officialTld: '.gov' },
  { aliases: ['mexico'], preferred: 'México', officialTld: '.gob.mx' },
  { aliases: ['colombia'], preferred: 'Colombia', officialTld: '.gov.co' },
  { aliases: ['espana', 'spain'], preferred: 'España', officialTld: '.gob.es' },
  { aliases: ['argentina'], preferred: 'Argentina', officialTld: '.gob.ar' },
  { aliases: ['chile'], preferred: 'Chile', officialTld: '.gob.cl' },
  { aliases: ['peru'], preferred: 'Perú', officialTld: '.gob.pe' },
  { aliases: ['brasil', 'brazil'], preferred: 'Brasil', officialTld: '.gov.br' },
]
function detectGeography(question: string): Geography | undefined {
  const norm = ' ' + normalizeResearchText(question) + ' '
  return GEOGRAPHY.find(item => item.aliases.some(alias => norm.includes(' ' + alias + ' ')))
}
function mentionsGeography(source: string, hostname: string, geo: Geography): boolean {
  return geo.aliases.some(alias => source.includes(alias))
    || (geo.officialTld !== undefined && hostname.toLowerCase().endsWith(geo.officialTld))
}
function phraseAnchor(question: string): string | undefined {
  const quoted = /["“]([^"”]{5,80})["”]/u.exec(question)?.[1]
  if (quoted && researchFocus(quoted).length > 0) return normalizeResearchText(quoted)
  // Roman numeral or numeric designation is part of the identity, not an
  // interchangeable time period (Artemis II vs Artemis III).
  const named = /\b([A-ZÁÉÍÓÚ][\p{L}\d-]{2,})\s+((?:II|III|IV|VI|VII|VIII|IX|X|[2-9]))\b/u.exec(question)
  return named ? normalizeResearchText(named[0]) : undefined
}
function aliasesForPhrase(phrase: string): string[] {
  const equivalents: Record<string, string> = { ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' }
  const separator = phrase.indexOf(' ')
  if (separator < 0 || phrase.indexOf(' ', separator + 1) >= 0) return [phrase]
  const digit = equivalents[phrase.slice(separator + 1)]
  return digit ? [phrase, phrase.slice(0, separator) + ' ' + digit] : [phrase]
}

/** Auditable screening result. A relevant search hit still must be opened. */
export interface ResearchRelevance {
  readonly relevant: boolean
  readonly score: number
  readonly reason: 'matched' | 'off_topic' | 'wrong_geography' | 'wrong_entity' | 'blocked_page'
}

/**
 * Screen a search lead for the actual user's topic, entity, and geography.
 * @param question - Unmodified original user question.
 * @param source - Search hit with untrusted metadata.
 * @param domain - Classified research topic, used for authority tie-break only.
 * @returns Topic-relevance diagnostics without claiming source truth.
 */
export function assessResearchRelevance(question: string, source: WebSearchSource, domain = 'general'): ResearchRelevance {
  let url: URL
  try { url = new URL(source.url) } catch { return { relevant: false, score: 0, reason: 'off_topic' } }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { relevant: false, score: 0, reason: 'off_topic' }
  if (filterSearchConstraints(question, [source]).length === 0) return { relevant: false, score: 0, reason: 'off_topic' }
  const raw = [source.title ?? '', source.snippet ?? '', url.pathname].join(' ')
  if (/(?:captcha|just a moment|verify you are human|unusual traffic|access denied|robot check|challenge-platform|cf-chl)/iu.test(raw))
    return { relevant: false, score: 0, reason: 'blocked_page' }
  if (headlinesOnly(question)) {
    const relevant = selectSearchLeads(question, [source]).length > 0
    return { relevant, score: relevant ? 10 : 0, reason: relevant ? 'matched' : 'off_topic' }
  }
  if (/\b(?:poblacion|population)\b/u.test(normalizeResearchText(question))
    && !/\b(?:poblacion|population|demografia|demographics|habitantes|inhabitants|censo|census)\b/u.test(normalizeResearchText(raw)))
    return { relevant: false, score: 0, reason: 'off_topic' }
  const haystack = normalizeResearchText(raw)
  const precision = preciseSearchAnchors(question)
  if (precision.length > 0 && selectSearchLeads(question, [source]).length === 0)
    return { relevant: false, score: 0, reason: 'wrong_entity' }
  const named = precision.length === 0 ? phraseAnchor(question) : undefined
  if (named && !aliasesForPhrase(named).some(alias => (' ' + haystack + ' ').includes(' ' + alias + ' ')))
    return { relevant: false, score: 0, reason: 'wrong_entity' }
  const geo = detectGeography(question)
  if (geo && !mentionsGeography(haystack, url.hostname, geo))
    return { relevant: false, score: 0, reason: 'wrong_geography' }
  const focus = researchFocus(question)
  // Never count a hostname alone as topical evidence: example.org is not a scientific answer.
  const synonyms: Record<string, readonly string[]> = {
    aps: ['atencion primaria', 'primer nivel', 'primary health care'],
    dolar: ['usd', 'exchange rate', 'tipo de cambio'],
    cambio: ['exchange rate', 'divisa'],
    alzheimer: ['alzheimer disease'],
    futbol: ['football', 'soccer'],
    beisbol: ['baseball', 'mlb'],
    dengue: ['arbovirosis dengue'],
  }
  const supported = focus.filter(token =>
    (/[\p{Script=Han}]/u.test(token)
      ? haystack.includes(token)
      : (' ' + haystack + ' ').includes(' ' + token + ' '))
      || (synonyms[token] ?? []).some(alias => haystack.includes(alias))).length
  const required = focus.length === 0 ? 0 : focus.length >= 3 ? 2 : 1
  if (supported < required && !named && precision.length === 0) return { relevant: false, score: 0, reason: 'off_topic' }
  // If no topical words exist, we cannot establish match from a URL-only result.
  if (supported === 0 && !named && precision.length === 0) return { relevant: false, score: 0, reason: 'off_topic' }
  const authority = /(?:^|\.)(?:gov|gov\.do|gob\.do|edu|int)$/u.test(url.hostname)
    || (domain === 'public_health' && /(?:^|\.)(?:paho\.org|who\.int)$/u.test(url.hostname))
  return { relevant: true, score: Math.min(100, supported * 12 + (named || precision.length > 0 ? 20 : 0) + (geo ? 12 : 0) + (authority ? 10 : 0)), reason: 'matched' }
}

const READ_INTENT_WORDS = new Set((
  'please favor por dime tell find busca buscar consulta consultar verify verifica comprobar check compare comparar '
  + 'necesito quiero detalles detallado complete completo info explicame explain me document documento fuente source '
  + 'doi citation cita referencia reference se saber whether si review revisa investigar research exact exacto model modelo device dispositivo'
).split(/\s+/u))

const READ_CONTEXT_ALIASES: Record<string, readonly string[]> = {
  ficha: ['datasheet', 'data sheet', 'technical specifications', 'technical data'],
  tecnica: ['technical', 'datasheet', 'technical specifications'],
  datasheet: ['data sheet', 'technical data', 'technical specification', 'technical specifications', 'operating voltage',
    'especificaciones tecnicas', 'ficha tecnica'],
  specification: ['specifications', 'especificacion', 'especificaciones', 'datos tecnicos'],
  specifications: ['specification', 'especificacion', 'especificaciones', 'datos tecnicos'],
  especificaciones: ['specification', 'specifications', 'datasheet'],
  manual: ['instructions', 'instrucciones', 'user guide', 'guia de usuario', 'operating instructions'],
  compatibility: ['compatible', 'compatibilidad', 'supported', 'supports', 'requirements', 'requisitos'],
  compatibilidad: ['compatible', 'compatibility', 'supported', 'supports', 'requirements', 'requisitos'],
  lanzamiento: ['launch'], lanzara: ['launch'], launch: ['lanzamiento', 'lanzar', 'lanzara'],
  mision: ['mission'], mission: ['mision'], calendario: ['schedule'], schedule: ['calendario', 'cronograma'],
}

/**
 * A discovered precise identity is not enough to classify a fetched excerpt
 * as relevant when the request asks for a particular topic about that identity.
 * This check uses only literal body text and ordinary cross-language topic
 * terms; it does not verify a factual claim or demand both entities in one
 * comparison source.
 * @param question - Original research objective.
 * @param excerpt - Bounded literal rendered body window.
 * @returns Whether the particular requested context appears in that window.
 */
export function hasResearchReadContext(question: string, excerpt: string): boolean {
  const anchors = preciseSearchAnchors(question)
  if (anchors.length === 0 || definitionSearchCode(question) !== undefined) return true
  let residual = normalizeResearchText(question)
  for (const anchor of anchors) residual = residual.replaceAll(normalizeResearchText(anchor), ' ')
  const allTerms = researchFocus(residual).filter(term => !READ_INTENT_WORDS.has(term))
  const documentTerms = allTerms.filter(term =>
    /^(?:datasheet|ficha|specifications?|especificaciones?|manual|compatibility|compatibilidad)$/u.test(term))
  const terms = documentTerms.length > 0 ? documentTerms : allTerms
  if (terms.length === 0) return true
  const body = ' ' + normalizeResearchText(excerpt) + ' '
  return terms.some(term => body.includes(' ' + term + ' ')
    || (READ_CONTEXT_ALIASES[term] ?? []).some(alias => body.includes(' ' + alias + ' ')))
}


/**
 * Detect anti-bot challenge HTML rather than pretending it contains evidence.
 * @param body - Upstream HTML or text.
 * @returns True for known human-verification responses.
 */
export function isBlockedResearchBody(body: string): boolean {
  // MediaWiki advertises edit-only CAPTCHA configuration even to public readers.
  const start = body.slice(0, 8000)
    .replace(/"wgConfirmEditCaptchaNeededForGenericEdit"\s*:\s*"hcaptcha"/gu, '')
    .replace(/"wgConfirmEditHCaptchaSiteKey"/gu, '')
  if (/(?:^|<(?:title|h1)\b[^>]*>)\s*(?:(?:website|site|service|sitio web|sitio|servicio)\s+)?(?:scheduled maintenance|under maintenance|temporarily unavailable|en mantenimiento|temporalmente no disponible)\s*[.!]?\s*(?:<\/(?:title|h1)>|$)/iu.test(start)) return true
  return /<title[^>]*>\s*(?:just a moment|captcha|access denied)/iu.test(start)
    || /cf-chl|g-recaptcha|hcaptcha|verify you are human|checking your browser|unusual traffic|robot verification/iu.test(start)
}

/**
 * Extract a bounded legible prefix of already-retrieved source text.
 * @param body - Provider-bounded original text.
 * @param kind - Web fetch content type.
 * @param maxChars - Maximum characters returned.
 * @returns Plain text excerpt with script, navigation and markup removed.
 */
export function readableResearchExcerpt(body: string, kind: 'html' | 'text', maxChars = 1600): string {
  const bounded = body.slice(0, kind === 'html' ? 600_000 : 48_000)
  const content = kind === 'html'
    ? bounded.replace(/<(script|style|nav|footer|header|head)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/giu, ' ')
      .replace(/<!--[^]*?-->/gu, ' ')
      .replace(/<(?:[^<>"']|"[^"]*"|'[^']*')*(?:>|$)/gu, ' ')
    : bounded
  const namedEntities = new Map([
    ['&nbsp;', ' '], ['&amp;', '&'], ['&lt;', '<'], ['&gt;', '>'], ['&quot;', '"'],
  ])
  return content.replace(/&#(\d+);/gu, (_full, n: string) => {
    const code = Number(n)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' '
  }).replace(/&[a-z]+;/giu, token => namedEntities.get(token.toLowerCase()) ?? token)
    .replace(/\s+/gu, ' ').trim().slice(0, maxChars)
}
