import { describe, expect, it } from 'vitest'
import type { CallId, StreamChunk } from '@phoenix-ai/dsh-llm'
import { visibleLanguage, localToolFormatRepair, checkSpanishStream } from '../src/visible-language.ts'

describe('Finix visible language across tool continuation', () => {
  it('keeps the configured Spanish over stale English team narration', () => {
    expect(visibleLanguage('es-DO','Team conversational language: English (en).','crea una página web profesional con imágenes')).toBe('es')
    expect(visibleLanguage('es','Team conversational language: English (en).','')).toBe('es')
    expect(localToolFormatRepair('es')).toContain('No se ejecutó nada')
  })
  it('guides recovery through exact discovery and one native action before other searches', () => {
    expect(localToolFormatRepair('es')).toContain('nombre exacto')
    expect(localToolFormatRepair('es')).toContain('antes de otra búsqueda')
    expect(localToolFormatRepair('en')).toContain('exact name')
    expect(localToolFormatRepair('en')).toContain('before another search')
  })
  it('honors an explicit human request for a different response language', () => {
    expect(visibleLanguage('es','', 'Respóndeme en inglés.')).toBe('en')
    expect(visibleLanguage('en','', 'Answer in Spanish, please.')).toBe('es')
    expect(visibleLanguage('es','', 'Traduce el texto `answer in English`')).toBe('es')
  })
  it('uses a genuine Spanish request when no language preference or team hint is configured', () => {
    expect(visibleLanguage(undefined,undefined,'creara una pagina web profesional elegante con imagenes dale')).toBe('es')
    expect(visibleLanguage(undefined,undefined,'example.ts')).toBeUndefined()
  })
})

it.each(['renderiza el intro', 'sigue+', 'reanuda el episodio 1'])(
  'keeps Spanish for the short video follow-up %s despite old English team prose', (message) => {
    expect(visibleLanguage(undefined, 'Team conversational language: English (en).', message)).toBe('es')
  },
)

describe('non-destructive local language guard', () => {
  async function check(parts: string[], repair?: (fragment: string) => Promise<string | undefined>) {
    async function* source() {
      yield { type: 'block-start', index: 0, blockType: 'text' } as const
      for (const text of parts) yield { type: 'text-delta', index: 0, text } as const
    }
    const result = []
    for await (const item of checkSpanishStream(source(), 'Explica la situación en español.', repair)) result.push(item)
    return result.filter(item => item.type === 'text-delta').map(item => item.text).join('')
  }

  it('repairs an English opening before showing any answer', async () => {
    expect(await check(['I will ', 'explain the situation.'], async () => 'Explicaré la situación.')).toBe('Explicaré la situación.')
  })

  it('preserves already visible Spanish prose while correcting later drift', async () => {
    const parts = ['Podemos comenzar por identificar las necesidades. ', 'The situation is complicated. ', 'Después evaluamos alternativas.']
    expect(await check(parts, async () => 'La situación es complicada.')).toBe(
      'Podemos comenzar por identificar las necesidades. La situación es complicada. Después evaluamos alternativas.',
    )
  })

  it('preserves specialized terminology and quoted non-Latin text', async () => {
    const parts = ['Primero se establece un objetivo común. ', 'El término self-concept puede aparecer en una referencia. ', 'La cita contiene «中».']
    expect(await check(parts)).toBe(parts.join(''))
  })
})

describe('fused-artifact and splice regressions', () => {
  async function guarded(parts: string[], repair?: (fragment: string) => Promise<string | undefined>) {
    async function* source() {
      yield { type: 'block-start', index: 0, blockType: 'text' } as const
      for (const text of parts) yield { type: 'text-delta', index: 0, text } as const
    }
    const lexical = async (fragment: string) => /regresiónexistentes/u.test(fragment) ? ['regresiónexistentes'] : []
    const result = []
    for await (const item of checkSpanishStream(source(), 'Resume el estado de las pruebas.', repair, lexical)) result.push(item)
    return result.filter(item => item.type === 'text-delta').map(item => item.text).join('')
  }

  it('quarantines a fused-word artifact and repairs it without fusing the boundaries', async () => {
    const out = await guarded(['Revisé las ', 'pruebas de regresiónexistentes ', 'del corte final.'],
      async fragment => fragment.replace('regresiónexistentes', 'regresión'))
    expect(out).toBe('Revisé las pruebas de regresión del corte final.')
    expect(out).not.toContain('regresiónexistentes')
  })

  it('fails closed with the review placeholder when a fused artifact cannot be repaired', async () => {
    const out = await guarded(['Revisé las pruebas de regresiónexistentes.'], async () => undefined)
    expect(out).toBe('[Fragmento pendiente de revisión lingüística.]')
    expect(out).not.toContain('regresiónexistentes')
  })

  it('preserves exact boundary whitespace when repairing an English drift mid-message', async () => {
    const out = await guarded(['La toma abrió con el faro. ', 'The final frame was wrong. ', 'Después verificamos la continuidad.'],
      async fragment => fragment === 'The final frame was wrong.' ? 'El fotograma final era incorrecto.' : undefined)
    expect(out).toBe('La toma abrió con el faro. El fotograma final era incorrecto. Después verificamos la continuidad.')
    expect(out).not.toContain('  ')
  })
})
describe('continuous pre-publication language protection', () => {
  it('publishes checked Spanish before punctuation and preserves a split literal', async () => {
    let resumed = false
    const parts = ['Estoy revisando los detalles de la ', 'prueba con «una frase ', 'en otro idioma» y más datos.']
    async function* source(): AsyncGenerator<StreamChunk> {
      for (const text of parts) {
        yield { type: 'text-delta', index: 0, text }
        resumed = true
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: parts.join('') } }
    }
    const stream = checkSpanishStream(source(), 'Revisa la prueba.')
    const initial = await stream.next()
    if (initial.done) throw Error('Expected first visible streaming chunk')
    const first: StreamChunk = initial.value
    expect(resumed).toBe(false)
    expect(first).toMatchObject({ type: 'text-delta' })
    const events = [first]
    for await (const event of stream) events.push(event)
    expect(visible(events)).toBe(parts.join(''))
  })

  async function inspect(parts: Array<string | StreamChunk>, repair?: (text: string) => Promise<string | undefined>) {
    async function* source(): AsyncGenerator<StreamChunk> {
      for (const part of parts) yield typeof part === 'string' ? { type: 'text-delta', index: 0, text: part } : part
    }
    const events = []
    for await (const item of checkSpanishStream(source(), 'Explícame el resultado en español.', repair)) events.push(item)
    return events
  }
  function visible(events: Awaited<ReturnType<typeof inspect>>) {
    return events.flatMap(event => event?.type === 'text-delta' ? [event.text] : []).join('')
  }

  it('repairs an accidental English sentence after an accepted Spanish sentence and never republishes the accepted prefix', async () => {
    const raw = 'Ya terminé. The situation is complicated. Seguimos mañana.'
    const events = await inspect(['Ya terminé. ', 'The situation is ', 'complicated. ', 'Seguimos mañana.', {
      type: 'block-end', index: 0, block: { type: 'text', text: raw },
    }], async text => text.replace('The situation is complicated.', 'La situación es complicada.'))
    const expected = 'Ya terminé. La situación es complicada. Seguimos mañana.'
    expect(visible(events)).toBe(expected)
    expect(events.findLast(event => event?.type === 'block-end')).toEqual({ type: 'block-end', index: 0, block: { type: 'text', text: expected } })
  })

  it('keeps inspecting text after a tool call without touching the tool arguments', async () => {
    const tool = { type: 'tool-call-delta' as const, index: 1, id: 'call-a' as CallId, argumentsDelta: '{"query":"中文"}' }
    const events = await inspect(['Voy a revisar. ', tool, { type: 'text-delta', index: 2, text: 'Resultado: revisa中mos todo.' }], async text => text.replace('revisa中mos', 'revisamos'))
    expect(events).toContainEqual(tool)
    expect(visible(events)).toBe('Voy a revisar. Resultado: revisamos todo.')
  })

  it('reassembles fragmented surrogate pairs and accents without altering valid Unicode', async () => {
    const raw = 'Listo 😀. Cate\u0301. '
    const events = await inspect(['Listo \uD83D', '\uDE00. Cate', '\u0301. '])
    expect(visible(events)).toBe(raw)
  })

  it('never leaks drift when the bounded repair itself fails', async () => {
    let attempts = 0
    const events = await inspect(['Ya terminé. ', 'Esto es 中.'], async () => { attempts++; return 'Esto es 中.' })
    expect(visible(events)).toContain('Ya terminé.')
    expect(visible(events)).not.toContain('中')
    expect(attempts).toBeLessThanOrEqual(2)
  })

  it('preserves legitimate citations, medicines, proper names and code', async () => {
    const raw = 'La doctora Wang usa metformina. El manual dice «The situation is complicated». \`const x = "中文"\`.'
    const events = await inspect([raw], async () => { throw Error('No repair expected for literals') })
    expect(visible(events)).toBe(raw)
  })
})


it('uses the last unambiguous human language for a context-only follow-up, not tool narration', () => {
  expect(visibleLanguage(undefined, 'Team conversational language: English (en).', '¿Y ahora?', ['Necesito que revises el resultado completo.'])).toBe('es')
  expect(visibleLanguage(undefined, undefined, 'OK', ['Please explain the result in detail.'])).toBe('en')
  expect(visibleLanguage('es-DO', undefined, 'Answer in English.', ['Necesito revisar el video.'])).toBe('en')
})


it.skipIf(process.platform !== 'win32').each(['foundé', 'rediscozo', 'contraplato', 'parzial', 'thing', 'firsts', 'cieglas', 'discorporación'])(
  'identifies the observed lexical glitch %s for contextual review', async (word) => {
    const { spanishLexicalCandidates } = await import('../src/spanish-lexical.ts')
    expect(await spanishLexicalCandidates('El resultado es ' + word + ' y se puede revisar.', 'Revisa el trabajo.')).toContain(word)
  },
)

it.skipIf(process.platform !== 'win32')('keeps explicit user vocabulary, drug names with dosages, code, and Dominican vocabulary', async () => {
  const { spanishLexicalCandidates } = await import('../src/spanish-lexical.ts')
  const words = await spanishLexicalCandidates(
    'Están chévere y pueden parquear. Elena usa metformina 500 mg. El modelo Qwen procesa \x60tool_search\x60 y la guagua.',
    'Elena usa metformina y está en la guagua con Qwen.',
  )
  expect(words).not.toContain('metformina')
  expect(words).not.toContain('chévere')
  expect(words).not.toContain('parquear')
  expect(words).not.toContain('guagua')
  expect(words).not.toContain('Qwen')
})

it.skipIf(process.platform !== 'win32')('quarantines multiple real lexical and Unicode faults, checks corrected replies and never republishes the prefix', async () => {
  const { spanishLexicalCandidates } = await import('../src/spanish-lexical.ts')
  const parts = ['El trabajo está listo. ', 'Ya encontré una thing musical. ', 'Soy parzial: falta una revisión. ', 'Tenemos la 限制.']
  async function* source(): AsyncGenerator<StreamChunk> {
    for (const text of parts) yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: parts.join('') } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const batches: string[][] = []
  const result = []
  for await (const event of checkSpanishStream(source(), 'Revisa el trabajo.', undefined, spanishLexicalCandidates, async (entries) => {
    batches.push(entries.map(entry => entry.fragment))
    return new Map(entries.map(entry => [entry.id, entry.fragment
      .replace('thing musical', 'pieza musical').replace('parzial', 'parcial').replace('限制', 'limitación')]))
  })) result.push(event)
  expect(batches).toHaveLength(1)
  expect(batches[0]).toHaveLength(3)
  const expected = 'El trabajo está listo. Ya encontré una pieza musical. Soy parcial: falta una revisión. Tenemos la limitación.'
  expect(result.flatMap(event => event.type === 'text-delta' ? [event.text] : []).join('')).toBe(expected)
  expect(result.find(event => event.type === 'block-end')).toEqual({ type: 'block-end', index: 0, block: { type: 'text', text: expected } })
})

it.skipIf(process.platform !== 'win32')('rejects new lexical glitches introduced by the contextual repair itself', async () => {
  const { spanishLexicalCandidates } = await import('../src/spanish-lexical.ts')
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'El trabajo est\u00e1 listo. Ya found\u00e9 la causa.' }
  }
  let rounds = 0
  const events = []
  for await (const event of checkSpanishStream(source(), 'Revisa el trabajo.', undefined, spanishLexicalCandidates, async (entries) => {
    rounds++
    return new Map(entries.map(entry => [entry.id, entry.fragment.replace('found\u00e9', rounds === 1 ? 'rediscozo' : 'encontr\u00e9')]))
  })) events.push(event)
  expect(rounds).toBe(2)
  expect(events.flatMap(event => event.type === 'text-delta' ? [event.text] : []).join('')).toBe('El trabajo est\u00e1 listo. Ya encontr\u00e9 la causa.')
})

describe('bounded streaming of ordinary Spanish prose', () => {
  it('continues emitting after the initial phrase instead of waiting for the sentence end', async () => {
    const text = 'Voy a construir el proyecto nuevo desde cero: primero localizo Blender instalado, luego escribo el script de escena '
      + '(ratón, gorra roja hacia atrás, cadena dorada, boombox, callejón con grafiti), rig, animación de 15 s '
      + 'y render ligero en CPU. Entrego .blend + fotograma de prueba, y después el MP4.'
    let consumed = 0
    let emitted = ''
    const checkpoints: number[] = []
    async function* source(): AsyncGenerator<StreamChunk> {
      for (const piece of text.match(/.{1,3}/gu) ?? []) {
        consumed += piece.length
        yield { type: 'text-delta', index: 0, text: piece }
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    }
    for await (const chunk of checkSpanishStream(source(), 'Crea un proyecto Blender en español.')) {
      if (chunk.type !== 'text-delta') continue
      emitted += chunk.text
      checkpoints.push(consumed)
    }
    expect(emitted).toBe(text)
    expect(checkpoints[1]).toBeLessThan(75)
    expect(Math.max(...checkpoints.slice(1).map((n, i) => n - (checkpoints[i] ?? n)))).toBeLessThan(100)
  })
})

it('does not split an English clause into fragments that evade the language check', async () => {
  const text = 'Estoy revisando el informe y luego The final frame was wrong. Después seguimos.'
  async function* source(): AsyncGenerator<StreamChunk> {
    for (const piece of text.match(/.{1,3}/gu) ?? []) {
      yield { type: 'text-delta', index: 0, text: piece }
    }
  }
  const events: StreamChunk[] = []
  for await (const chunk of checkSpanishStream(source(), 'Responde en español.',
    async fragment => fragment.replace('The final frame was wrong.', 'el fotograma final era incorrecto.'))) events.push(chunk)
  const emitted = events.flatMap(chunk => chunk.type === 'text-delta' ? [chunk.text] : []).join('')
  expect(emitted).toBe('Estoy revisando el informe y luego el fotograma final era incorrecto. Después seguimos.')
})
