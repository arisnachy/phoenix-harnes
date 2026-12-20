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
