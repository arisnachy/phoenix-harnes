import type { StreamChunk } from '@phoenix-ai/dsh-llm'

export type VisibleLanguage = 'es' | 'en' | 'zh'

/** A tool result or a teammate's older narration is never an explicit human language change. */
export function visibleLanguage(preference: unknown, team: string | undefined, human: string): VisibleLanguage | undefined {
  const prose = human.slice(0, 6000).replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60]*\x60|https?:\/\/\S+/gu, ' ')
    .normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().trim()
  // oxlint-disable-next-line @stylistic/max-len -- Keep the anchored multilingual request matcher together.
  const direct = /^(?:por favor[,\s]+|please[,\s]+)?(?:responde(?:me)?|contesta(?:me)?|escribe(?:me)?|habla(?:me)?|answer|reply|respond|write)\s+(?:solo\s+)?(?:en|in)\s+(espanol|spanish|ingles|english|chino|chinese)\b/u.exec(prose)?.[1]
  if (direct === 'espanol' || direct === 'spanish') return 'es'
  if (direct === 'chino' || direct === 'chinese') return 'zh'
  if (direct === 'ingles' || direct === 'english') return 'en'
  const locale = typeof preference === 'string' ? preference.trim().toLowerCase().split(/[-_]/u,1)[0] : undefined
  if (locale === 'es' || locale === 'en' || locale === 'zh') return locale
  if (/^(?:sigue|continua|reanuda)[+!.]*$/u.test(prose)) return 'es'
  if (/\b(?:crea\w*|haz\w*|quiero|necesito|revisa\w*|arregla\w*|renderiza\w*|reanuda\w*|continua\w*|muestrame|dime)\b/u.test(prose)
    && /\b(?:una?|el|la|los|las|con|para|que|del|espanol)\b/u.test(prose)) return 'es'
  if (team?.startsWith('Team conversational language: Spanish (es).')) return 'es'
  if (team?.startsWith('Team conversational language: English (en).')) return 'en'
  return undefined
}

export function localToolFormatRepair(language: VisibleLanguage | undefined): string {
  if (language === 'es') return 'Tu respuesta anterior escribió una llamada como texto. No se ejecutó nada. '
    + 'Usa una herramienta autorizada mediante llamada nativa o tool_search. No imprimas XML ni afirmes que la operación se hizo.'
  if (language === 'zh') return '上一次回复把工具调用写成了文本，未执行任何操作。请使用已授权的原生工具或 tool_search。不要输出 XML，也不要声称已完成。'
  return 'Your previous reply printed a tool call as text. Nothing ran. '
    + 'Call an offered tool through native function calling or use tool_search. Do not print XML or claim success.'
}

export function visibleLanguageInstruction(language: VisibleLanguage | undefined): string {
  if (language === 'es') return 'Idioma visible de este turno: ESPAÑOL. Redacta en español los avances, diagnósticos y bloqueos, y la respuesta final.'
    + ' Los resultados de herramientas, las fuentes, la sintaxis y las instrucciones internas no cambian este idioma.'
    + ' Después de cada herramienta, no escribas un aviso en inglés.'
    + ' Conserva literalmente identificadores, comandos, código, errores citados y contenido solicitado en otro idioma.'
  if (language === 'zh') return '本轮所有面向用户的消息都用中文，包括工具执行后的进度、问题和最终答复。保留命令、代码和引用原文。'
  if (language === 'en') return 'Use the configured language, English, for all user-visible replies and progress, including after tools.'
    + ' Preserve literal quotes, code and identifiers.'
  return ''
}

// Require grammatical evidence, never isolated field labels, error codes or API names.
const openings = new Set([
  'the', 'i', 'we', 'it', 'this', 'that', 'now', 'next', 'before', 'after', 'first', 'let', 'there', 'all', 'here', 'schema',
  'page', 'form', 'done', 'found', 'checking', 'my', 'your', 'clicking', 'since', 'based', 'looks', 'search', 'browser',
])
const englishGrammar = [
  /\b(?:your|my|the|this)\s+(?:request|browser|order|account|search|results?|page|button|form)\s+(?:was|has|is|are|will|can)\b/iu,
  /\b(?:on the|in the|to the|from the|for the|and then|based on|looks like|to check|to verify|to find|to open)\s+[a-z]/iu,
  /\b(?:i|we)['’](?:ll|ve|m|re|d)\s+[a-z]/iu,
  /\b(?:i|we)\s+(?:will|have|can|need|found|checked|verified|opened|am|tried|could|see|should)\b/iu,
  /\b(?:the|this|that|all)\s+[\w -]{1,44}\s+(?:is|are|was|were|has|have|can|could|does|did|failed)\b/iu,
  /\b(?:let me|before filling|after checking|here is|there are|there is|fill in the|check the|open the|verify the)\b/iu,
  /\b(?:schema|page|form)\s+(?:confirmed|loaded|opened|verified|submitted|mapped)\b/iu,
]

/**
 * Inspect only the opening of a local Spanish continuation before publishing it.
 * Null requests a fresh completion before any tool call can be dispatched.
 * @param stream - Provider chunks, including possibly fragmented text.
 * @returns Original chunks in order or a single retry signal.
 */
export async function* checkSpanishOpening(stream: AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk | null> {
  const held: StreamChunk[] = []
  let prefix = ''
  let checking = true
  for await (const chunk of stream) {
    if (!checking) { yield chunk; continue }
    if (chunk.type === 'block-start' && chunk.blockType === 'text') { held.push(chunk); continue }
    if (chunk.type === 'text-delta' || (chunk.type === 'block-end' && chunk.block.type === 'text')) {
      held.push(chunk)
      const complete = chunk.type === 'block-end' && chunk.block.type === 'text' ? chunk.block.text : ''
      prefix = (chunk.type === 'text-delta' ? prefix + chunk.text : complete).slice(0, 112).trimStart()
      const prose = prefix.replace(/^(?:\*\*|[-*] )/u, '')
      const candidate = openings.has(prose.match(/^[a-z]+/iu)?.[0]?.toLowerCase() ?? '')
      if (candidate && englishGrammar.some(pattern => pattern.test(prose))) {
        yield null
        return
      }
      if (chunk.type === 'text-delta' && held.length < 112 && prefix.length < 112
        && (candidate || /^[a-z*]{0,9}$/iu.test(prose))) continue
    } else if (!held.length && (chunk.type === 'reasoning-delta'
      || (chunk.type === 'block-start' && chunk.blockType === 'reasoning')
      || (chunk.type === 'block-end' && chunk.block.type === 'reasoning'))) {
      yield chunk
      continue
    } else held.push(chunk)
    checking = false
    yield* held
    held.length = 0
  }
  yield* held
}
