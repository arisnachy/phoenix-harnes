import type { TranslateNS } from '@phoenix-ai/dsh-client-ui-slots'
import type { ToolRowVariant } from './tool-call-model.ts'

type Language = 'es' | 'en' | 'zh'

// Strip only for language evidence. Keep the original description untouched.
// Quotes, code, URLs, file paths, identifiers and acronyms must not decide the language.
function proseForLanguage(description: string): string {
  return description
    .replace(/\x60{1,3}[\s\S]*?(?:\x60{1,3}|$)|"[^"\n]*(?:"|$)|“[^”]*(?:”|$)|'[^'\n]*(?:'|$)|‘[^’]*(?:’|$)/gu, ' ')
    .replace(/https?:\/\/\S+|(?:[A-Za-z]:)?[\\/][^\s]+|[\p{L}\d_.-]+\.[\p{L}\d]{1,12}\b/gu, ' ')
    .replace(/\b(?:[A-Za-z]+\d[\w-]*|[A-Z]{2,}|\w+_\w+|[a-z]+[A-Z]\w*)\b/gu, ' ')
    .trim()
}

// Require several independent grammatical clues in a prose phrase. A single
// borrowed word, command verb, proper name or identifier is insufficient.
// This deliberately abstains rather than guessing translations.
const EN_GRAMMAR = [
  /\b(?:the|an|a|this|these|those)\b/giu,
  /\b(?:and|or|but)\b/giu,
  /\b(?:in|on|of|for|from|with|into|by|at|to)\b/giu,
  /\b(?:is|are|was|were|has|have|can|will|should)\b/giu,
]
const ES_GRAMMAR = [
  /\b(?:el|la|los|las|un|una|unos|unas|este|estas|estos)\b/giu,
  /\b(?:y|o|pero|sino)\b/giu,
  /\b(?:en|de|del|para|por|con|desde|hasta|al)\b/giu,
  /\b(?:es|son|está|están|fue|fueron|puede|pueden|debe)\b/giu,
]

function grammarKinds(prose: string, grammar: readonly RegExp[]): number {
  return grammar.reduce((count, pattern) => count + Number((prose.match(pattern)?.length ?? 0) > 0), 0)
}

function confidentDescriptionLanguage(description: string): Language | undefined {
  const prose = proseForLanguage(description).normalize('NFC')
  const letters = prose.match(/\p{L}/gu) ?? []
  const han = prose.match(/\p{Script=Han}/gu) ?? []
  const words = prose.match(/\p{Script=Latin}[\p{Script=Latin}\p{M}]*/gu) ?? []
  if (han.length >= 6 && han.length / Math.max(letters.length, 1) >= 0.8) return 'zh'
  // Exact, conventional shell-description phrases have a clear language
  // even without enough conjunctions for the prose detector. Match complete
  // display phrases, not isolated words or arbitrary commands.
  if (words.length > 1 && /^(?:list files|list running processes|show working tree status)$/iu.test(prose)) return 'en'
  if (words.length < 4) return undefined
  const en = grammarKinds(prose, EN_GRAMMAR)
  const es = grammarKinds(prose, ES_GRAMMAR)
  const englishForm = /\b[a-z]{4,}ing\b/iu.test(prose)
  const spanishForm = /[áéíóúüñ¿¡]/iu.test(prose) || /^(?:\p{L}{2,}(?:ar|er|ir))\b/iu.test(prose)
  if (es === 0 && (en >= 3 || en >= 2 && englishForm)) return 'en'
  if (en === 0 && (es >= 3 || es >= 2 && spanishForm)) return 'es'
  return undefined
}

/** Replace only a high-confidence foreign description's *display* text.
 * The caller retains exact description in diagnostics and never touches args. */
export function localizeToolDescription(
  description: string | undefined, variant: ToolRowVariant, t: TranslateNS<'conversation'>,
): { summary: string; replaced: boolean } {
  if (description === undefined || (variant !== 'bash' && variant !== 'code')) {
    return { summary: description ?? '', replaced: false }
  }
  const expected = t('toolDescription.locale')
  if (expected !== 'es' && expected !== 'en' && expected !== 'zh') return { summary: description, replaced: false }
  const observed = confidentDescriptionLanguage(description)
  if (observed === undefined || observed === expected) return { summary: description, replaced: false }
  return { summary: t(variant === 'bash' ? 'toolDescription.shell' : 'toolDescription.code'), replaced: true }
}
