/** High-confidence presentation route for the reviewed exact native length calculator. */
const DIRECT = new RegExp(
  '^\\u00bf?(?:(?:por favor[, ]+|please +|puedes +|podrias +|can you +|could you +))?(?:crea(?:me|'
  + 'r)?|haz(?:me|er)?|disena|construye|genera|quiero|necesito|create|build|make|design|generate|'
  + 'i want|show me|convert|convierte|convertir)\\s+', 'u')
const FORM_LEAD = new RegExp(
  '^(?:(?:un|una|el|la|a|an|the|native|nativa|nativo|interactive|interactiva|interactivo|length|'
  + 'longitud|simple)\\s+){0,5}(?:interfaz|interface|calculadora|calculator|conversor|convertidor|'
  + 'converter|convertir|convert|conversion)\\b', 'u')
const NATIVE = new RegExp(
  '\\b(?:interfaz inteligente|smart interface|componentes nativos|native components|(?:dentro del|'
  + 'en el|inside the|in the|in) chat|chat[- ]native|native chat|sin html|no html|without html|'
  + 'no uses html)\\b', 'u')
const INTERACTIVE = new RegExp(
  '\\b(?:interactiv[aoe]s?|interactive|control(?:es)? deslizante(?:s)?|deslizadores?|deslizador|'
  + 'slider(?:s)?|range input|tiempo real|real[- ]time|live results|resultados? en vivo)\\b', 'u')
const NO_INTERFACE = new RegExp(
  '\\b(?:solo (?:el )?(?:codigo|texto)|only (?:code|text)|code only|text only|'
  + 'sin (?:usar )?(?:interfaz|interaccion)|without (?:an? )?(?:interface|interaction)|'
  + 'no quiero (?:una? )?interfaz|no (?:crees|hagas) (?:una? )?interfaz|(?:don\'t|do not) (?:create|'
  + 'build) (?:an? )?interface)\\b', 'u')
const NO_HTML = new RegExp(
  '\\b(?:no (?:uses?|utilices?|usar|use|quiero) (?:el |the )?(?:html|canvas)|no (?:una? |'
  + 'an? )?(?:pagina html|pagina web|html page|website)|sin (?:usar )?(?:html|canvas)|'
  + 'without (?:using )?(?:html|canvas)|no html)\\b', 'gu')
// Any unresolved positive/ambiguous HTML or Canvas request defeats native-only routing.
// The preceding negative-clause removal is deliberately narrow.
const HTML_REQUEST = /\b(?:html|canvas|pagina web|sitio web|website|webpage|landing page)\b/u
const COMPETING_TASK = new RegExp(
  '\\b(?:y|ademas|tambien|luego|and|also|then)\\s+(?:crea|genera|publica|envia|manda|busca|'
  + 'investiga|adjunta|create|generate|publish|send|search|research|attach)\\b', 'u')
const CONVERSION = new RegExp(
  '\\b(?:conversor(?:a)?|convertidor(?:a)?|converter|convertir|convert|converts|converting|'
  + 'convierte|convierta|conversion)\\b', 'u')
const LENGTH = new RegExp(
  '\\b(?:longitud(?:es)?|lengths?)\\b', 'u')
// Known non-native units, including variants/mixed-unit requests. Ambiguous
// unrestricted output sets also remain on the ordinary route.
const UNSUPPORTED = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:feet|foot|ft|pies|yardas?|yards?|yd|millas?|miles?|mi|'
  + 'decimetros?|decimeters?|decimetres?|dm|hectometros?|hectometers?|hectometres?|hm|'
  + 'decametros?|decameters?|decametres?|dam|micrometros?|micrometers?|micrometres?|'
  + 'microns?|micras?|[µμu]m|nanometros?|nanometers?|nanometres?|nm|'
  + 'picometros?|picometers?|picometres?|pm|angstroms?|ångströms?|'
  + 'megametros?|megameters?|megametres?|gigametros?|gigameters?|gigametres?|'
  + 'parsecs?|light[- ]years?|anos luz|unidades astronomicas)(?![\\p{L}\\p{N}])', 'u')
const OPEN_UNITS = /\b(?:todas (?:las )?unidades|all (?:length )?units|cualquier unidad|any unit|otras unidades|other units)\b/u
const UNIT_TERMS = [
  /^(?:mm|milimetros?|millimeters?|millimetres?)$/u,
  /^(?:cm|centimetros?|centimeters?|centimetres?)$/u,
  /^(?:m|metros?|meters?|metres?)$/u,
  /^(?:km|kilometros?|kilometers?|kilometres?)$/u,
  /^(?:inches?|pulgadas?)$/u,
] as const
// Parse one declared source and its list of targets, never count disconnected
// unit words elsewhere in the prompt (for example slider limits).
const UNIT = '(?:' + UNIT_TERMS.map(pattern => pattern.source.slice(1, -1)).join('|') + ')'
const CONVERSION_VERB = /\b(?:convertir|convert|converts|converting|convierte|convierta)\b/gu
const CONVERTER_NOUN = /\b(?:conversor(?:a)?|convertidor(?:a)?|converter|conversion)\b/gu
const UNIT_LIST_START = new RegExp(
  '^(?:\\s+(?:longitudes?|lengths?))?(?:\\s+(?:de|from))?\\s+(' + UNIT + ')(?![\\p{L}\\p{N}])', 'u')
// One directed conversion edge admits the first target. Additional targets
// are a list of outputs, not additional directed input/output edges.
const UNIT_FIRST_TARGET = new RegExp(
  '^(?:\\s*[/→]\\s*|\\s*->\\s*|\\s+(?:a|en|to|into)\\s+)('
  + UNIT + ')(?![\\p{L}\\p{N}])', 'u')
const UNIT_LIST_NEXT = new RegExp(
  '^(?:\\s*[,/]\\s*(?:(?:y|and|e)\\s+)?|\\s+(?:y|and|e)\\s+)('
  + UNIT + ')(?![\\p{L}\\p{N}])', 'u')
// The tail may describe this one UI only. A second directional edge with
// nonnumeric endpoints is ambiguous even when its unit names are unknown.
// Numeric control ranges (e.g. 0 a 250) are not edges.
// "With a slider" is an English article, not a Spanish conversion. The
// ambiguous Spanish connector a is only recognized between short unit symbols.
const EXTRA_EDGE = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:\\p{L}{1,40}\\s*(?:→|->|\\s+(?:to|into)\\s+)\\s*\\p{L}{1,40}'
  + '|\\p{L}{1,3}\\s+a\\s+\\p{L}{1,3})(?![\\p{L}\\p{N}])', 'u')
const EXTRA_CLAUSE = /\b(?:plus|also|tambien|ademas|as well as|in addition|otra conversion|another conversion)\b/u
const UI_TAIL = new RegExp(
  '^(?:(?:y|and)\\s+)?(?:'
  + 'en tiempo real|in real time|en vivo|live|con\\s+(?:un|una|el|la|controles?|deslizador)|'
  + 'with\\s+(?:a|an|the|slider|controls?|live)|usando|utilizando|using|sin html|without html|'
  + 'no html|no uses html|control(?:es)? deslizante(?:s)?|range input|slider|deslizador|'
  + 'reiniciar|reinicia|reset|mostrar|muestra|show|display|'
  + 'debe seguir funcionando|must (?:work|continue working)|datos ficticios|fictional data|'
  + 'usa los componentes nativos|use native components)\\b', 'u')

function onlyUiTail(tail: string): boolean {
  if (EXTRA_EDGE.test(tail) || EXTRA_CLAUSE.test(tail)) return false
  // Each nonempty sentence has to start with a UI-specific modifier; an unknown
  // separate task or output does not inherit the native-only route.
  const clauses = tail.split(/[.!?;]+/u).map(clause => clause.replace(/^\s*,?\s*/u, '').trim()).filter(Boolean)
  return clauses.every(clause => UI_TAIL.test(clause))
}

const GENERAL_LENGTH_ONLY = new RegExp(
  '^(?:(?:un|una|a|an|the|native|nativ[ao]|interactiv[ao]|interactive|simple)\\s+)*'
  + '(?:(?:length\\s+)?converter|conversor(?:a)?|convertidor(?:a)?)'
  + '(?:\\s+interactiv[ao])?(?:\\s+de\\s+longitud)?'
  + '(?:\\s+(?:with a slider|con un deslizador|en tiempo real|in real time))?[.!]?$', 'u')
// Separate dimensions/compound converters are outside the one-input native
// contract. This is a conservative semantic-route exclusion, not a formula parser.
const OTHER_DIMENSION = new RegExp(
  '\\b(?:temperatur[ae]s?|fahrenheit|celsius|kelvin|peso|weight|masa|mass|kilogramos?|kilograms?|'
  + 'gramos?|grams?|libras?|pounds?|onzas?|ounces?|volumen|volume|litros?|liters?|litres?|'
  + 'monedas?|currency|dolares?|dollars?|euros?|velocidad|speed|area|superficie|'
  + 'tiempo de duracion|duration|segundos?|seconds?|horas?|hours?|minutos?|minutes?)\\b', 'u')

// Explicit other measurement symbols and a separately requested input are
// incompatible with the reviewed one-input length form.
const OTHER_FORM = new RegExp(
  '\\b(?:kg|kgs|lb|lbs|oz|ml|otro control|otro deslizador|segundo control|another control|'
  + 'another slider|second control|second slider)\\b|°\\s*[cf]\\b', 'u')

function oneSupportedUnitList(request: string, subject: string): boolean {
  const verbs = [...request.matchAll(CONVERSION_VERB)]
  const nouns = [...request.matchAll(CONVERTER_NOUN)]
  if (verbs.length > 1 || nouns.length > 1 || OTHER_DIMENSION.test(request) || OTHER_FORM.test(request)) return false
  const verb = verbs[0]
  const noun = nouns[0]
  const marker = verb ?? noun
  if (!marker) return false
  if (verb && noun && noun.index > verb.index) return false
  let remaining = request.slice(marker.index + marker[0].length)
  const start = UNIT_LIST_START.exec(remaining)
  if (!start) return verbs.length === 0 && LENGTH.test(subject) && GENERAL_LENGTH_ONLY.test(subject)
  const source = start[1]
  if (!source) return false
  const sourceUnit = UNIT_TERMS.findIndex(unit => unit.test(source))
  remaining = remaining.slice(start[0].length)
  const first = UNIT_FIRST_TARGET.exec(remaining)
  const firstTarget = first?.[1]
  if (!first || !firstTarget || sourceUnit < 0) return false
  const targetUnit = UNIT_TERMS.findIndex(unit => unit.test(firstTarget))
  if (targetUnit < 0 || targetUnit === sourceUnit) return false
  const seen = new Set([sourceUnit, targetUnit])
  remaining = remaining.slice(first[0].length)
  let next: RegExpExecArray | null
  while ((next = UNIT_LIST_NEXT.exec(remaining)) !== null) {
    const target = next[1]
    if (!target) return false
    const unit = UNIT_TERMS.findIndex(term => term.test(target))
    if (unit < 0 || seen.has(unit)) return false
    seen.add(unit)
    remaining = remaining.slice(next[0].length)
  }
  return onlyUiTail(remaining)
}

/** Classify one explicit native/interactive length-conversion deliverable, not one-shot arithmetic.
 * @param text - Original current human request.
 * @returns Presentation intent only, never permission or a tool execution.
 */
export function nativeLengthFormIntent(text: string): boolean {
  if (text.length === 0 || text.length > 4096) return false
  const request = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim()
  const direct = DIRECT.exec(request)
  if (!direct || NO_INTERFACE.test(request) || COMPETING_TASK.test(request) || !CONVERSION.test(request)
    || UNSUPPORTED.test(request) || OPEN_UNITS.test(request)) return false
  const subject = request.slice(direct[0].length)
  const native = NATIVE.test(request)
  const interactive = INTERACTIVE.test(request)
  if ((!native && !interactive) || (!FORM_LEAD.test(subject) && !/^(?:convert|convierte|convertir)\s+$/u.test(direct[0])))
    return false
  if (HTML_REQUEST.test(request.replace(NO_HTML, ' '))) return false
  return oneSupportedUnitList(request, subject)
}
