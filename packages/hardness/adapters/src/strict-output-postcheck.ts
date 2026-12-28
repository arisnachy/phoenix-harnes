/**
 * Deterministic lexical, schema, and channel-isolation post-check for strict user outputs.
 * Prevents token-level counting/forbidden-letter slips and agent scratchpad leaks
 * via targeted single-field micro-retries before emitting the final response.
 */

export interface StrictOutputConstraints {
  readonly jsonOnly: boolean
  readonly expectedKeys: readonly string[]
  readonly exactWordCount?: number
  readonly maximumWordCount?: number
  readonly minimumWordCount?: number
  readonly targetTextField?: string
  readonly forbiddenLetters: readonly string[]
}

export interface StrictOutputViolation {
  readonly code:
    | 'INVALID_JSON'
    | 'EXTRA_TEXT_OUTSIDE_JSON'
    | 'MISSING_KEYS'
    | 'UNEXPECTED_KEYS'
    | 'WORD_COUNT_MISMATCH'
    | 'FORBIDDEN_LETTER'
    | 'INTERNAL_SCRATCHPAD_LEAK'
  readonly field?: string
  readonly message: string
}

export interface StrictOutputCheckResult {
  readonly ok: boolean
  readonly violations: readonly StrictOutputViolation[]
  readonly microRetryPrompt?: string
  readonly sanitizedJson?: string
}

const SCRATCHPAD_LEAK_RE = /<\/?(?:phoenix_cognitive_execution|scratchpad|tool_call)(?:\s[^<>]*?)?>/iu

function normalizeLetterVariants(letter: string): string[] {
  const base = letter.toLowerCase()
  switch (base) {
    case 'a': return ['a', 'á', 'A', 'Á']
    case 'e': return ['e', 'é', 'E', 'É']
    case 'i': return ['i', 'í', 'I', 'Í']
    case 'o': return ['o', 'ó', 'O', 'Ó']
    case 'u': return ['u', 'ú', 'ü', 'U', 'Ú', 'Ü']
    default: return [base, base.toUpperCase()]
  }
}

function maskQuotedClauses(text: string): string {
  // Quoted examples and code are data, not instructions. Keep quoted single
  // letters available for explicit lipogram constraints.
  return text.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\r\n]*\x60/gu, ' ').replace(/"(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}])'[^'\r\n]*'(?![\p{L}\p{N}])|“[^”]*”|‘[^’]*’|«[^»]*»/gu, (quoted) => {
    const literal = quoted.slice(1, -1)
    return /^[a-záéíóúü]$/iu.test(literal) ? ' ' + literal + ' ' : ' '
  })
}

export function parseStrictOutputConstraints(requestText: string): StrictOutputConstraints | undefined {
  const normalized = requestText.normalize('NFC')
  const instructions = maskQuotedClauses(normalized)
  // A file's serialization format and explicit negations do not constrain the chat reply.
  const negatedJson = new RegExp(
    "\\b(?:no|not|never|don't|do not)\\s+"
      + '(?:(?:devuelv[ae]s?|responde|respondas|entreg[ae]s?|gener[ae]s?|quiero|return|respond|output|emit|write)\\s+)?'
      + '(?:(?:solo|solamente|[úu]nicamente|only)\\s+)?(?:(?:en|con|in|with)\\s+)?'
      + '(?:(?:un|a)\\s+)?(?:objeto\\s+)?json\\b',
    'giu',
  )
  const replyText = instructions.replace(
    /\b(?:guard[ae]|save|store)\s+(?:(?:solo|solamente|[úu]nicamente|only)\s+)?(?:(?:un|a)\s+)?(?:objeto\s+)?json\b/giu,
    ' ',
  ).replace(negatedJson, ' ')
  const jsonOnly = /\b(?:solo|solamente|únicamente|unicamente|only)\s+(?:(?:en|in)\s+)?(?:(?:un|a)\s+)?(?:objeto\s+)?json\b/iu
    .test(replyText)
    || /\b(?:json\s+puro|devuelve\s+(?:un\s+)?json|responde\s+(?:en|con)\s+json|strict\s+json|valid\s+json)\b/iu
      .test(replyText)

  const wordCountSuffix = '\\s+(\\d{1,5})\\s+(?:palabras|words)\\b'
  const maximumPattern = new RegExp(
    '\\b(?:m[aá]ximo(?:\\s+de)?|hasta|no\\s+m[aá]s\\s+de|at\\s+most|maximum(?:\\s+of)?|up\\s+to)' + wordCountSuffix, 'iu',
  )
  const minimumPattern = new RegExp(
    '\\b(?:m[ií]nimo(?:\\s+de)?|al\\s+menos|no\\s+menos\\s+de|at\\s+least|minimum(?:\\s+of)?)' + wordCountSuffix, 'iu',
  )
  const maxMatch = maximumPattern.exec(instructions)
  const minMatch = minimumPattern.exec(instructions)
  // Strip bounded and negated/approximate phrases before the legacy "de N palabras" form.
  const exactInstructions = instructions.replace(maximumPattern, ' ').replace(minimumPattern, ' ')
    .replace(/\b(?:m[aá]s|menos|cerca|alrededor|aproximadamente)\s+de\s+\d{1,5}\s+(?:palabras|words)\b/giu, ' ')
    .replace(/\b(?:no|not)\s+(?:exactamente|exactly|de)\s+\d{1,5}\s+(?:palabras|words)\b/giu, ' ')
  const wordMatch = /\b(?:exactamente|exactly|de)\s+(\d{1,5})\s+(?:palabras|words)\b/iu.exec(exactInstructions)
  const exactWordCount = wordMatch ? Number(wordMatch[1]) : undefined
  const maximumWordCount = maxMatch ? Number(maxMatch[1]) : undefined
  const minimumWordCount = minMatch ? Number(minMatch[1]) : undefined

  const forbidden = new Set<string>()
  // Match complete single-letter tokens, never prefixes of nouns.
  const letter = '[a-záéíóúü](?![\\p{L}\\p{M}\\p{N}_])'
  const forbiddenClauseRe = new RegExp(
    '\\b(?:sin(?:\\s+usar)?|prohibid[oa]s?|no\\s+uses?|without)\\s+'
      + '(?:(?:las?\\s+)?(?:letras?|vocales?|letters?|vowels?)\\s+)?'
      + '(' + letter + '(?:\\s*(?:,|/|\\by\\b|\\bni\\b|\\bo\\b|\\band\\b|\\bor\\b)\\s*' + letter + ')*)',
    'giu',
  )
  for (const match of instructions.matchAll(forbiddenClauseRe)) {
    const rawList = match[1] ?? ''
    // English "without a number" is an article, not a forbidden A.
    const following = instructions.slice(match.index + match[0].length)
    if (/^without\s+a$/iu.test(match[0]) && /^\s+\p{L}/u.test(following)) continue
    for (const token of rawList.split(/[,/]|(?:\s+(?:y|ni|o|and|or)\s+)/iu)) {
      const ch = token.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
      if (/^[a-z]$/u.test(ch)) forbidden.add(ch)
    }
  }

  // Only a declared list of JSON keys is a schema. Quoted values/examples are not keys.
  const quotedKey = '["\']([a-z_][a-z0-9_]{1,48})["\']'
  const keyListPattern = new RegExp(
    '\\b(?:json\\s+con(?:\\s+las?\\s+(?:claves|llaves|campos))?|(?:claves|llaves|campos|keys|fields))'
      + '\\s*:?[ \\t]*(' + quotedKey + '(?:\\s*(?:,|\\by\\b|\\be\\b|\\band\\b)\\s*' + quotedKey + ')*)',
    'iu',
  )
  const keyList = jsonOnly ? keyListPattern.exec(normalized)?.[1] : undefined
  const keyMatches = [...(keyList ?? '').matchAll(new RegExp(quotedKey, 'giu'))]
    .map(m => m[1] ?? '')
    .filter(Boolean)
  const expectedKeys = [...new Set(keyMatches)]
  const fieldHint = /\b(?:campo|llave|field|key)\s+["']?([a-z_][a-z0-9_]{1,48})["']?/iu.exec(normalized)?.[1]
  const targetTextField = fieldHint
    ?? (expectedKeys.includes('dictamen') ? 'dictamen' : undefined)

  if (!jsonOnly && exactWordCount === undefined && maximumWordCount === undefined
    && minimumWordCount === undefined && forbidden.size === 0) return undefined
  return {
    jsonOnly,
    expectedKeys,
    ...(exactWordCount !== undefined && Number.isSafeInteger(exactWordCount) ? { exactWordCount } : {}),
    ...(maximumWordCount !== undefined && Number.isSafeInteger(maximumWordCount) ? { maximumWordCount } : {}),
    ...(minimumWordCount !== undefined && Number.isSafeInteger(minimumWordCount) ? { minimumWordCount } : {}),
    ...(targetTextField ? { targetTextField } : {}),
    forbiddenLetters: [...forbidden],
  }
}

export function sanitizeStrictJsonOutput(
  rawText: string,
  expectedKeys: readonly string[] = [],
): string | undefined {
  const trimmed = rawText.trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (expectedKeys.length === 0) return JSON.stringify(record)
  const clean: Record<string, unknown> = {}
  for (const key of expectedKeys) {
    if (Object.hasOwn(record, key)) clean[key] = record[key]
  }
  return JSON.stringify(clean)
}

export function verifyStrictOutputPayload(
  rawOutput: string,
  constraints: StrictOutputConstraints,
): StrictOutputCheckResult {
  const violations: StrictOutputViolation[] = []
  const trimmed = rawOutput.trim()

  if (SCRATCHPAD_LEAK_RE.test(trimmed)) {
    violations.push({
      code: 'INTERNAL_SCRATCHPAD_LEAK',
      message: 'La salida filtró metadatos internos o trazas de scratchpad del agente.',
    })
  }

  let parsedRecord: Record<string, unknown> | undefined
  if (constraints.jsonOnly) {
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
      violations.push({
        code: 'EXTRA_TEXT_OUTSIDE_JSON',
        message: 'La respuesta incluye texto o formato fuera del objeto JSON puro.',
      })
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        violations.push({ code: 'INVALID_JSON', message: 'La salida no es un objeto JSON válido.' })
      } else {
        parsedRecord = parsed as Record<string, unknown>
      }
    } catch (error) {
      violations.push({
        code: 'INVALID_JSON',
        message: `JSON inválido (${error instanceof Error ? error.message : 'parse error'}).`,
      })
    }
  }

  if (parsedRecord && constraints.expectedKeys.length > 0) {
    const record = parsedRecord
    const missing = constraints.expectedKeys.filter(k => !Object.hasOwn(record, k))
    const unexpected = Object.keys(record).filter(k => !constraints.expectedKeys.includes(k))
    if (missing.length > 0) {
      violations.push({
        code: 'MISSING_KEYS',
        message: `Faltan llaves obligatorias en el JSON: ${missing.join(', ')}.`,
      })
    }
    if (unexpected.length > 0) {
      violations.push({
        code: 'UNEXPECTED_KEYS',
        message: `El JSON contiene llaves no solicitadas: ${unexpected.join(', ')}.`,
      })
    }
  }

  let targetValue: string | undefined
  let targetFieldName = constraints.targetTextField
  if (parsedRecord) {
    if (targetFieldName && typeof parsedRecord[targetFieldName] === 'string') {
      targetValue = parsedRecord[targetFieldName] as string
    } else if (!targetFieldName) {
      const firstStringEntry = Object.entries(parsedRecord).find(([, v]) => typeof v === 'string')
      if (firstStringEntry) {
        targetFieldName = firstStringEntry[0]
        targetValue = firstStringEntry[1] as string
      }
    }
  } else if (!constraints.jsonOnly) {
    targetValue = trimmed
  }

  if (targetValue !== undefined) {
    const words = targetValue.trim() ? targetValue.trim().split(/\s+/u) : []
    if (constraints.exactWordCount !== undefined && words.length !== constraints.exactWordCount) {
      violations.push({
        code: 'WORD_COUNT_MISMATCH',
        ...(targetFieldName ? { field: targetFieldName } : {}),
        message: `El campo '${targetFieldName ?? 'texto'}' tiene ${words.length} palabras en vez de exactamente ${constraints.exactWordCount}.`,
      })
    }
    if (constraints.maximumWordCount !== undefined && words.length > constraints.maximumWordCount) {
      violations.push({
        code: 'WORD_COUNT_MISMATCH',
        ...(targetFieldName ? { field: targetFieldName } : {}),
        message: 'La respuesta supera el máximo de ' + constraints.maximumWordCount + ' palabras.',
      })
    }
    if (constraints.minimumWordCount !== undefined && words.length < constraints.minimumWordCount) {
      violations.push({
        code: 'WORD_COUNT_MISMATCH',
        ...(targetFieldName ? { field: targetFieldName } : {}),
        message: 'La respuesta no alcanza el mínimo de ' + constraints.minimumWordCount + ' palabras.',
      })
    }
    if (constraints.forbiddenLetters.length > 0) {
      const variants = constraints.forbiddenLetters.flatMap(normalizeLetterVariants)
      const offendingWord = words.find(word => variants.some(v => word.includes(v)))
      if (offendingWord) {
        const hitLetter = variants.find(v => offendingWord.includes(v)) ?? constraints.forbiddenLetters[0]
        violations.push({
          code: 'FORBIDDEN_LETTER',
          ...(targetFieldName ? { field: targetFieldName } : {}),
          message: `Tu ${targetFieldName ?? 'texto'} falló: la palabra '${offendingWord}' contiene '${hitLetter}'.`,
        })
      }
    }
  }

  if (violations.length === 0) {
    const sanitizedJson = parsedRecord ? sanitizeStrictJsonOutput(trimmed, constraints.expectedKeys) : undefined
    return {
      ok: true,
      violations: [],
      ...(sanitizedJson !== undefined ? { sanitizedJson } : {}),
    }
  }

  const onlyTextFieldFailed = violations.every(v => v.code === 'WORD_COUNT_MISMATCH' || v.code === 'FORBIDDEN_LETTER')
  const details = violations.map(v => v.message).join(' ')
  const forbiddenSummary = constraints.forbiddenLetters.length > 0
    ? ` sin ${constraints.forbiddenLetters.join('/')}`
    : ''
  const countSummary = constraints.exactWordCount !== undefined
    ? ` de exactamente ${constraints.exactWordCount} palabras`
    : ''
  const microRetryPrompt = !constraints.jsonOnly
    ? 'Corrige únicamente los requisitos incumplidos de la respuesta: ' + details
    : onlyTextFieldFailed && targetFieldName
      ? `Micro-corrección requerida: ${details} No re-ejecutes todo el problema; reescribe únicamente el campo '${targetFieldName}'`
      + `${countSummary}${forbiddenSummary}, manteniendo intactos los demás valores del JSON y devuelve solo el JSON.`
      : `Post-check determinista falló: ${details} Devuelve únicamente el JSON exacto solicitado, `
      + 'sin metadatos internos ni texto fuera del JSON.'

  return { ok: false, violations, microRetryPrompt }
}
