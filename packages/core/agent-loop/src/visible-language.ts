import type { StreamChunk } from '@phoenix-ai/dsh-llm'

export type VisibleLanguage = 'es' | 'en' | 'zh'

/** A tool result or a teammate's older narration is never an explicit human language change. */
export function visibleLanguage(
  preference: unknown, team: string | undefined, human: string, priorHuman: readonly string[] = [],
): VisibleLanguage | undefined {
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
  // Use independent grammatical cues, not only command verbs. The newest
  // actual human text wins; a short ambiguous turn inherits conversation context.
  const words = prose.match(/[a-z]+/gu) ?? []
  const spanish = words.filter(word =>
    /^(?:el|la|los|las|un|una|que|para|pero|por|con|del|como|esto|eso|ahora|dime|puedes|quiero|necesito|hola)$/u.test(word)).length
  const english = words.filter(word =>
    /^(?:the|a|an|and|to|of|for|with|what|how|please|you|your|can|would|should|hello|explain)$/u.test(word)).length
  if (/[¿¡]/u.test(human) || spanish >= 2 && spanish > english) return 'es'
  if (english >= 2 && english > spanish) return 'en'
  if (/\p{Script=Han}/u.test(prose) && !/[a-z]{3}/iu.test(prose)) return 'zh'
  for (const previous of [...priorHuman].reverse()) {
    const remembered = visibleLanguage(undefined, undefined, previous)
    if (remembered !== undefined) return remembered
  }
  if (team?.startsWith('Team conversational language: Spanish (es).')) return 'es'
  if (team?.startsWith('Team conversational language: English (en).')) return 'en'
  return undefined
}

export function localToolFormatRepair(language: VisibleLanguage | undefined): string {
  if (language === 'es') return 'Tu respuesta anterior escribió una llamada como texto. No se ejecutó nada. '
    + 'Usa una llamada nativa a una herramienta del catálogo actual. Si falta y tool_search está disponible, '
    + 'busca un solo nombre exacto y usa la herramienta ofrecida en la siguiente solicitud antes de otra búsqueda. '
    + 'No imprimas XML ni afirmes que la operación se hizo.'
  if (language === 'zh') return '上一次回复把工具调用写成了文本，未执行任何操作。请使用已授权的原生工具或 tool_search。不要输出 XML，也不要声称已完成。'
  return 'Your previous reply printed a tool call as text. Nothing ran. '
    + 'Call a tool from the current catalog through native function calling. If missing and tool_search is available, '
    + 'search one exact name, then use the offered tool in the next request before another search. '
    + 'Do not print XML or claim success.'
}

export function visibleLanguageInstruction(language: VisibleLanguage | undefined): string {
  if (language === 'es') return 'Idioma visible de este turno: ESPAÑOL. Redacta en español los avances, diagnósticos y bloqueos, y la respuesta final.'
    + ' Aplica esta preferencia en silencio. No anuncies el idioma ni narres tus instrucciones internas.'
    + ' En los avances, ve directo al hallazgo o al siguiente paso concreto. Evita repetir promesas de reintento.'
    + ' Los resultados de herramientas, las fuentes, la sintaxis y las instrucciones internas no cambian este idioma.'
    + ' Mantén el español dentro de cada frase y después de cada herramienta. Revisa las palabras sueltas antes de enviarlas.'
    + ' Conserva literalmente identificadores, comandos, código, errores citados y contenido solicitado en otro idioma.'
  if (language === 'zh') return '本轮所有面向用户的消息都用中文，包括工具执行后的进度、问题和最终答复。保留命令、代码和引用原文。'
  if (language === 'en') return 'Use the configured language, English, for all user-visible replies and progress, including after tools.'
    + ' Preserve literal quotes, code and identifiers.'
  return ''
}


// Require grammatical evidence, never isolated field labels, error codes or API names.
const englishGrammar = [
  /\b(?:your|my|the|this)\s+(?:request|browser|order|account|search|results?|page|button|form)\s+(?:was|has|is|are|will|can)\b/iu,
  /\b(?:on the|in the|to the|from the|for the|and then|based on|looks like|to check|to verify|to find|to open)\s+[a-z]/iu,
  /\b(?:i|we)['’](?:ll|ve|m|re|d)\s+[a-z]/iu,
  /\b(?:i|we)\s+(?:will|have|can|need|found|checked|verified|opened|am|tried|could|see|should)\b/iu,
  /\b(?:the|this|that|all)\s+[\w -]{1,44}\s+(?:is|are|was|were|has|have|can|could|does|did|failed)\b/iu,
  /\b(?:let me|before filling|after checking|here is|there are|there is|fill in the|check the|open the|verify the)\b/iu,
  /\b(?:schema|page|form)\s+(?:confirmed|loaded|opened|verified|submitted|mapped)\b/iu,
]

type RepairVisibleFragment = (fragment: string, context: string) => Promise<string | undefined>
interface VisibleRepairEntry {
  id: number
  fragment: string
  context: string
  unknownWords: string[]
}
type RepairBatch = (entries: readonly VisibleRepairEntry[]) => Promise<ReadonlyMap<number, string>>
type LexicalCheck = (fragment: string, human: string) => Promise<string[]>
type TextDelta = Extract<StreamChunk, { type: 'text-delta' }>
type TextEnd = Extract<StreamChunk, { type: 'block-end' }>
type Pending = StreamChunk | {
  type: 'guard-fragment'
  index: number
  text: string
  needsRepair: boolean
  context: string
  unknownWords?: string[]
}
interface TextState { pending: string; raw: string; accepted: string; closed: boolean }

// Preserve literals exactly, including an opening delimiter whose closing delimiter is still streaming.
// Masking has the same UTF-16 length as the source so boundaries remain stable.
function literalRanges(text: string): RegExpMatchArray[] {
  // oxlint-disable-next-line @stylistic/max-len -- Keep the literal-span expression atomic.
  return [...text.matchAll(/(?:\x60{3,}[\s\S]*?(?:\x60{3,}|$)|\x60[^\x60]*(?:\x60|$)|«[^»]*(?:»|$)|“[^”]*(?:”|$)|"[^"\n]*(?:"|$)|https?:\/\/[^\s<>]+|\[[^\]\n]+\]\([^\)\n]+\))/gu)]
}

export function maskLanguageLiterals(text: string, human: string): string {
  const masked = text.split('')
  for (const match of literalRanges(text)) {
    const offset = match.index ?? 0
    for (let i = offset; i < offset + match[0].length; i++) masked[i] = ' '
  }
  // A foreign-script proper name explicitly supplied by the user is also literal evidence.
  const known = new Set([...human.matchAll(/(?:nombre|se llama|llamado|llamada|name is)\s*[:=]?\s*([\p{L}\p{M}]+)/giu)]
    .map(match => match[1]))
  for (const word of text.matchAll(/[\p{L}\p{M}]+/gu)) {
    if (!known.has(word[0]) || !Array.from(word[0]).some(char => /\p{L}/u.test(char) && !/\p{Script=Latin}/u.test(char))) continue
    const offset = word.index
    for (let i = offset; i < offset + word[0].length; i++) masked[i] = ' '
  }
  return masked.join('')
}

function multilingualIntent(human: string): boolean {
  // oxlint-disable-next-line @stylistic/max-len -- Preserve the explicit multilingual request matcher.
  return /(?:^|\n)\s*(?:por favor[, ]+)?(?:traduce|traducir|traducción|translate|escribe|write|responde|answer)\b.{0,140}\b(?:bilingüe|multilingüe|bilingual|multilingual|al inglés|al chino|en ambos idiomas|into English|into Spanish)\b/iu.test(human)
    || /^(?:por favor[, ]+)?(?:traduce|traducir|translate)\b/iu.test(human.trim())
}

function visibleSpanishIssue(text: string, human: string): boolean {
  const prose = maskLanguageLiterals(text, human)
  if (/[\uFFFD\p{Cs}]/u.test(text)) return true
  if (multilingualIntent(human)) return false
  if (Array.from(prose).some(char => /\p{L}/u.test(char) && !/\p{Script=Latin}/u.test(char))) return true
  if (englishGrammar.some(pattern => pattern.test(prose))) return true
  // High-confidence orthographic class, not an arbitrary unknown-word blacklist:
  // second-person singular preterites cannot take a written accent on -aste/-iste.
  // Ask contextual repair rather than guessing a verb or changing a medication/name.
  return /(?<![\p{L}\p{M}])\p{Ll}{2,}(?:áste|íste)(?![\p{L}\p{M}])/u.test(prose.normalize('NFC'))
}

function protectedContent(text: string, human: string): string[] {
  const humanNames = new Set(human.match(/\p{Lu}\p{Ll}+/gu) ?? [])
  return [
    ...literalRanges(text).map(match => match[0]),
    ...(text.match(/\b\d+(?:[.,]\d+)*\b|(?<!\p{L})[A-Z]{2,}(?!\p{L})/gu) ?? []),
    ...(text.match(/\p{Lu}\p{Ll}+/gu) ?? []).filter(word => humanNames.has(word)),
    ...[...text.matchAll(/(\p{L}+)\s+\d+(?:[.,]\d+)?\s*(?:mg|mcg|µg|g|ml|mL|UI)\b/giu)].map(match => match[1] ?? ''),
  ]
}

const spanishMarker = new RegExp(
  '^[¡¿]?(?:hola|estoy|estamos|para|que|con|el|la|las|los|un|una|unos|unas|de|del|desde|en|por|se|su|al|y'
    + '|primero|luego|como|cómo|voy|puedes|puedo|tienes|aquí|esta|este'
    + String.raw`|esto|quiero|vamos|hay|más|también|\p{L}*[áéíóúñ]\p{L}*)[,:;]?$`,
  'iu',
)

// A single English function word may be a legitimate name/term. It is not
// itself a defect, but do not release it before the following grammar arrives.
const partialEnglishCue = new RegExp(
  String.raw`\b(?:the|this|that|these|those|my|your|our|we|they|i|she|it|is|are|was|were|will|would|should|could)\b`, 'iu',
)

// Flush a complete sentence or a bounded clause. A partial word or Unicode
// surrogate never passes this boundary. Literal spans may contain punctuation.
function boundary(text: string, human: string, final: boolean): number {
  if (final) return text.length
  const masked = maskLanguageLiterals(text, human)
  for (const match of masked.matchAll(/[.!?](?=\s)|\n/gu)) {
    const at = match.index
    if (text[at] !== match[0]) continue
    if (match[0] === '.' && /\b(?:Dr|Dra|Sr|Sra|etc|pág|núm|aprox)$/iu.test(text.slice(0, at))) continue
    let end = at + 1
    while (end < text.length && /\s/u.test(text[end] ?? '')) end++
    return end
  }
  // Release short groups at Spanish word boundaries. Keep the next word
  // for context and never split a literal or a number/unit pair.
  if (text.length >= 16 && text.length <= 128 && !/[.!?]$/u.test(text)) {
    const groups = /^((?:[¡¿(]?\p{L}+[,:;)]? ){2,6})(?=\p{L}{2})/u.exec(text)
    const prefix = groups?.[1]
    if (prefix && prefix === masked.slice(0, prefix.length)
      && prefix.split(' ').some(word => spanishMarker.test(word))
      && !partialEnglishCue.test(prefix)
      && !visibleSpanishIssue(text, human)) {
      return prefix.length
    }
  }
  // Long prose without sentence punctuation: retain at least 96 characters of
  // look-ahead and never cut inside a semantic literal. Normal short sentences
  // flush promptly. Suspicious long clauses remain quarantined.
  if (text.length > 384 && !visibleSpanishIssue(text, human)) {
    const limit = Math.min(288, text.length - 96)
    const space = masked.lastIndexOf(' ', limit)
    if (space > 128 && /\s/u.test(text[space] ?? '') && !partialEnglishCue.test(masked.slice(0, space))
      && !literalRanges(text).some(m =>
        (m.index ?? 0) <= space && (m.index ?? 0) + m[0].length > space)) return space + 1
  }
  return 0
}

/**
 * Pre-publication sentence/clause guard. Normal prose streams with a small
 * look-ahead. If a fragment is suspect, finish draining the provider first,
 * then repair only quarantined fragments on the same model, never in parallel
 * with its first generation. Replay the corrected deltas and authoritative
 * final blocks together, preserving the already-published prefix.
 */
export async function* checkSpanishStream(
  stream: AsyncIterable<StreamChunk>,
  human: string,
  repair?: RepairVisibleFragment,
  lexical?: LexicalCheck,
  repairBatch?: RepairBatch,
): AsyncGenerator<StreamChunk> {
  const states = new Map<number, TextState>()
  const deferred: Pending[] = []
  let quarantine = false
  let rewritten = false
  let attempts = 0
  const maximumAttempts = 3
  const batchResults = new Map<Pending, string>()
  const acceptedTerms = new Set<string>()
  const validRepair = (item: Extract<Pending, { type: 'guard-fragment' }>, candidate: string | undefined): candidate is string =>
    !!candidate?.trim() && !visibleSpanishIssue(candidate, human)
      && protectedContent(item.text, human).every(literal => candidate.includes(literal))
  const validatesLexically = async (item: Extract<Pending, { type: 'guard-fragment' }>, candidate: string): Promise<boolean> => {
    if (!lexical || multilingualIntent(human)) return true
    const original = new Set(item.unknownWords ?? [])
    // Unknown terms preserved from the original may be valid domain words;
    // a correction must not introduce a NEW unreviewed lexical anomaly.
    return (await lexical(candidate, human)).every(word => original.has(word))
  }
  const state = (index: number): TextState => {
    let value = states.get(index)
    if (!value) {
      value = { pending: '', raw: '', accepted: '', closed: false }
      states.set(index, value)
    }
    return value
  }
  const fragments = function* (index: number, final: boolean): Generator<Pending> {
    const value = state(index)
    while (value.pending) {
      const end = boundary(value.pending, human, final)
      if (!end) break
      const original = value.pending.slice(0, end)
      value.pending = value.pending.slice(end)
      const context = value.raw.slice(0, Math.max(0, value.raw.length - value.pending.length - original.length)).slice(-240)
      yield { type: 'guard-fragment', text: original, index, needsRepair: visibleSpanishIssue(original, human), context }
    }
  }
  const materialize = async (item: Pending): Promise<StreamChunk> => {
    if (item.type === 'guard-fragment') {
      let text = item.text
      if (item.needsRepair) {
        const leading = /^\s*/u.exec(text)?.[0] ?? ''
        const trailing = /\s*$/u.exec(text)?.[0] ?? ''
        let candidate = batchResults.get(item)
        let fragmentAttempts = 0
        while (!validRepair(item, candidate) && repair && attempts < maximumAttempts && fragmentAttempts < 2) {
          attempts++
          fragmentAttempts++
          try { candidate = await repair(text.trim(), item.context) } catch { candidate = undefined }
          if (validRepair(item, candidate) && await validatesLexically(item, candidate)) break
          candidate = undefined
        }
        // Fail closed visibly rather than fabricate missing meaning or leak the
        // original defective text. The accepted prefix is never erased.
        text = leading + (validRepair(item, candidate) ? candidate.trim() : '[Fragmento pendiente de revisión lingüística.]') + trailing
        // Only accept repeated ambiguous vocabulary after the contextual
        // reviewer has deliberately preserved it, never after a hard failure.
        if (validRepair(item, candidate) && candidate.trim() === item.text.trim()) {
          for (const word of item.unknownWords ?? []) acceptedTerms.add(word)
        }
        rewritten ||= text !== item.text
      }
      state(item.index).accepted += text
      return { type: 'text-delta', index: item.index, text } satisfies TextDelta
    }
    if (item.type === 'block-end' && item.block.type === 'text') {
      const accepted = state(item.index).accepted
      rewritten ||= accepted !== item.block.text
      return { ...item, block: { ...item.block, text: accepted } } satisfies TextEnd
    }
    // Provider replay may contain the original uncorrected text. Never reuse it
    // after a rewrite; the canonical corrected history is the next request.
    if (item.type === 'finish' && rewritten && item.replayState !== undefined) return { type: 'finish', reason: item.reason }
    return item
  }
  const emit = async function* (item: Pending): AsyncGenerator<StreamChunk> {
    if (item.type === 'guard-fragment') {
      if (lexical && !multilingualIntent(human) && !/[\uFFFD\p{Cs}]/u.test(item.text)) {
        item.unknownWords = (await lexical(item.text, human)).filter(word => !acceptedTerms.has(word))
        item.needsRepair ||= item.unknownWords.length > 0
      }
      if (item.needsRepair) quarantine = true
    }
    if (quarantine) deferred.push(item)
    else yield await materialize(item)
  }

  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') {
      const value = state(chunk.index)
      if (value.closed) continue
      value.raw += chunk.text
      value.pending += chunk.text
      for (const item of fragments(chunk.index, false)) yield* emit(item)
      continue
    }
    if (chunk.type === 'block-end' && chunk.block.type === 'text') {
      const value = state(chunk.index)
      if (value.closed) continue
      // Some adapters supply only a final block or complete its streamed prefix.
      // Never re-introduce a divergent final block after publishing valid deltas.
      if (chunk.block.text.startsWith(value.raw)) {
        value.pending += chunk.block.text.slice(value.raw.length)
        value.raw = chunk.block.text
      }
      for (const item of fragments(chunk.index, true)) yield* emit(item)
      value.closed = true
      yield* emit(chunk)
      continue
    }
    if (chunk.type === 'finish' || chunk.type === 'block-start' && chunk.blockType !== 'text') {
      // Close pending visible prose ahead of a tool/reasoning boundary, but keep
      // the inspector available for subsequent visible blocks.
      for (const [index, value] of states) {
        if (!value.closed) for (const item of fragments(index, true)) yield* emit(item)
      }
    }
    yield* emit(chunk)
  }
  for (const [index, value] of states) {
    if (!value.closed) for (const item of fragments(index, true)) yield* emit(item)
  }
  if (repairBatch) {
    const suspect = deferred.filter((item): item is Extract<Pending, { type: 'guard-fragment' }> =>
      item.type === 'guard-fragment' && item.needsRepair)
    // One bounded request can review several linguistic fragments without
    // repeating the original conversation. Retry only unresolved entries.
    let unresolved = suspect.slice(0, 32)
    for (let round = 0; round < 2 && unresolved.length; round++) {
      let characters = 0
      const selected = unresolved.filter((item) => {
        characters += item.text.length
        return characters <= 12_000
      })
      if (!selected.length) break
      const entries = selected.map((item, id) => ({
        id, fragment: item.text.trim(), context: item.context, unknownWords: item.unknownWords ?? [],
      }))
      let reviewed: ReadonlyMap<number, string>
      try { reviewed = await repairBatch(entries) } catch { reviewed = new Map() }
      for (const [id, item] of selected.entries()) {
        const candidate = reviewed.get(id)
        if (validRepair(item, candidate) && await validatesLexically(item, candidate)) batchResults.set(item, candidate)
      }
      unresolved = unresolved.filter(item => !batchResults.has(item))
    }
  }
  for (const item of deferred) yield await materialize(item)
}
