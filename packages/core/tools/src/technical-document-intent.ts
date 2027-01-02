/** Bounded public technical-document intent; never authority or a URL. */
export interface NaturalTechnicalDocument {
  readonly namedSubject: string
  readonly model: string
}
const modelToken = '(?:[A-Z]{1,6}\\d{1,4}\\s+[A-Z]{1,6}\\d{1,4}|(?:[A-Z]{1,12}[-_]?\\d{1,6}|[0-9]{1,2}-[0-9]{3,6}[A-Z]?)(?:[-_][A-Z0-9]{1,8})?)'
const documentToken = '(?:(?:official|oficial)\\s+)?(?:ficha\\s+t[eé]cnica|technical\\s+specifications?|specifications?|especificaciones(?:\\s+t[eé]cnicas)?|data\\s*sheet|manual|technical\\s+documentation)(?:\\s+(?:official|oficial))?'
const lead = '(?:(?:por favor[,]?\\s+|please\\s+))?(?:(?:busca|buscar|consulta|consultar|verifica|comprueba|find|search|look up|check|verify|retrieve)\\s+)?(?:(?:la|las|el|los|the|a)\\s+)?'
const subjectPrefix = '(?:\\s+(?:del|de|para|for|of)\\s+)(?:(?:el|la|the)\\s+)?(?:(?:procesador|processor|cpu|equipo|workstation|producto|product|tarjeta|card|modelo|model)\\s+)?'
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const normalizeSpace = (text: string) => text.replace(/\s+/gu, ' ').trim()

// Each continuation must stay within the same public-document task. Unknown
// words/actions fail closed, rather than reframing independent tasks.
const specWords = new Set(('verifica comprueba confirma revisa check verify confirm review en la el las los de del fabricante pagina documento ficha tecnica oficial oficiales exacta exacto '
  + 'tipo tipos velocidad velocidades memoria soportada soportadas soportados compatible capacidad maxima maximo procesador cpu admite admision soporte ecc ram ddr2 ddr3 ddr4 ddr5 '
  + 'frecuencia potencia consumo voltaje temperatura dimensiones interfaces especificaciones y si ni una un placa madre base concreta concreto respecto diferencia diferencias '
  + 'incluye cita fuentes url urls enlace enlaces referencias publicas publica publico fuente datos exclusivamente solo utiliza usa busca busqueda tecnica '
  + 'in on the manufacturer page document official exact type types speed speeds memory supported capability capacity maximum processor cpu accepts support ecc ram '
  + 'frequency power consumption voltage temperature dimensions interfaces specifications and whether if motherboard board specific distinguish difference include cite '
  + 'source sources url urls link links references public only use search technical').split(' '))
const safeLimitationPatterns = [
  new RegExp('^(?:no (?:uses|utilices|consultes|leas) (?:archivos personales|datos '
    + '(?:privados|locales|de este equipo)|archivos locales)(?: ni (?:datos de este equipo|datos privados|archivos personales))?)$', 'u'),
  /^(?:no (?:hagas|realices) cambios)$/u,
  new RegExp('^(?:no inventes (?:informacion|datos|referencias|urls|enlaces)(?: si no (?:logras|puedes) '
    + 'verificar (?:la pagina|el documento|la fuente))?)$', 'u'),
  /^(?:(?:do not|don't) (?:use|read|access) (?:private files|local files|local data|personal data))$/u,
  new RegExp('^(?:(?:do not|don\'t) (?:make changes|invent (?:information|facts|urls|sources|data)(?: if '
    + '(?:you cannot|unable to) verify (?:the page|the source|the document))?))$', 'u'),
]
function safeLimitation(clause: string): boolean {
  return clause.split(/,\s*|\s+(?:y|and)\s+(?=(?:no|do not|don.t)\b)/u).every(part =>
    safeLimitationPatterns.some(pattern => pattern.test(part.trim())))
}
function safeContinuation(clause: string): boolean {
  const flat = normalizeSpace(fold(clause))
  if (/^(?:no|do not|don't)\b/u.test(flat)) return safeLimitation(flat)
  const spanishAction = /^(?:verifica|comprueba|confirma|revisa|incluye|cita|utiliza|usa|busca)\b/u
  const englishAction = /^(?:verify|check|confirm|review|include|cite|use|search)\b/u
  if (!spanishAction.test(flat) && !englishAction.test(flat)) return false
  if (/[^a-z0-9 ,'-]/u.test(flat)) return false
  const words = flat.match(/[a-z0-9]+/gu) ?? []
  return words.length > 1 && words.every(word => specWords.has(word))
}
function parseNamedSubject(subject: string): NaturalTechnicalDocument | undefined {
  const match = new RegExp('^(?:manufacturer\\s*:\\s*|fabricante\\s*:\\s*|brand\\s*:\\s*|marca\\s*:\\s*)?(?:"([^"\\r\\n]{2,60})"|([\\p{L}][\\p{L}.&-]*(?:\\s+[\\p{L}][\\p{L}.&-]*){0,4}))\\s+(' + modelToken + ')$', 'iu').exec(subject)
  if (!match?.[3]) return undefined
  const name = normalizeSpace(match[1] ?? match[2] ?? '')
  const model = normalizeSpace(match[3])
  const foldedName = fold(name)
  if (name.length < 2 || name.length > 60 || !/[\p{L}]/u.test(name)
    || !/^[\p{L}\p{N}][\p{L}\p{N} .&-]*$/u.test(name) || name.split(/\s+/u).length > 5
    || /\b(?:compare|comparar|compara|versus|vs|and|or|y|o)\b/u.test(foldedName)
    || /\b(?:with|con|sin|not|no|mi|my|this|esta)\b/u.test(foldedName)
    || /\b(?:este|unknown|desconocido|manual|datasheet|ficha|modelo|model|procesador)\b/u.test(foldedName)
    || /\b(?:processor|cpu|equipo|product|document|busca|find|verifica|paciente)\b/u.test(foldedName)
    || /\b(?:patient|cuenta|account|correo|email|personal|password|secreto|secret)\b/u.test(foldedName)
    || /\b(?:private|privado|privada|send|envia|enviar|delete|borra|instala)\b/u.test(foldedName)
    || /\b(?:install|create|crea|official|oficial|specifications|especificaciones|consulta|precio)\b/u.test(foldedName)
    || /\b(?:price)\b/u.test(foldedName)
    || /^(?:DDR[2345]|ECC|RAM|CPU|GPU|BIOS|UEFI|SSD|NVME|[kMGT]?\d+(?:MHz|GHz|GB|TB|W|V))$/iu.test(model)) return undefined
  return { namedSubject: name, model }
}
/**
 * Recognize one documentary lookup for one literal named product only.
 * Safe explicit limitations may follow the primary clause; no general task
 * summarization, provider selection, hostname guessing or private context.
 * @param text - Original current human text.
 * @returns Exact named subject/model or undefined outside the bounded lane.
 */
export function parseNaturalTechnicalDocument(text: string): NaturalTechnicalDocument | undefined {
  if (text.length < 8 || text.length > 800 || /[\x00-\x1f\x7f\p{Cf}]/u.test(text)
    || /(?:https?:\/\/|(?:^|\s)-?(?:site|filetype|ext|inurl|intitle):|\b10\.\d{4,9}\/[\w.\/-]+|@)/iu.test(text)) return undefined
  const flat = normalizeSpace(text.normalize('NFKC'))
  const clauses = flat.split(/[.!?;](?:\s+|$)/u).map(normalizeSpace).filter(Boolean)
  if (clauses.length === 0 || clauses.length > 8 || !clauses.slice(1).every(safeContinuation)) return undefined
  const first = (clauses[0] ?? '').replace(/\s*\((?:solo (?:informaci[oó]n|datos) p[uú]blic[ao]s? del fabricante|public manufacturer information only)\)\s*$/iu, '').trim()
  const documentFirst = new RegExp('^' + lead + documentToken + subjectPrefix + '(.{3,110})$', 'iu').exec(first)
  if (documentFirst?.[1]) return parseNamedSubject(documentFirst[1])
  const subjectFirst = new RegExp('^(.{3,110}?)\\s+' + documentToken + '$', 'iu').exec(first)
  return subjectFirst?.[1] === undefined ? undefined : parseNamedSubject(subjectFirst[1])
}
