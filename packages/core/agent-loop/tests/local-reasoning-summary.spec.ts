import { describe, expect, it, vi } from 'vitest'
import { LocalReasoningSummary } from '../src/local-reasoning-summary.ts'

const chunk = 'Compare the collection dates and the geographic scope. The reports cover different weeks. '.repeat(5)
const wait = () => new Promise(resolve => setTimeout(resolve, 0))

describe('local public reasoning summary', () => {
  it('emits only the structured result, and forces loopback CPU inference in the configured language', async () => {
    const output = { title: 'Reviso las fechas', paragraph: 'Comparo las semanas cubiertas por los dos informes.' }
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ message: { content: JSON.stringify(output) } }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
    tap.push(0, chunk)
    await wait()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(String(url)).toBe('http://127.0.0.1:11449/api/chat')
    expect(init?.redirect).toBe('error')
    expect(JSON.parse(String(init?.body)).options.num_gpu).toBe(0)
    expect(String(init?.body)).toContain('espa\u00f1ol')
    expect(emit).toHaveBeenCalledWith(0, output)
    tap.close()
  })

  it('derives a Spanish title from the structured sentence without a second generation', async () => {
    const paragraph = 'Compruebo si ambas escenas mantienen la misma luz.'
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      message: { content: JSON.stringify({ paragraph }) },
    }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {
      tap.push(0, chunk)
      await wait()
      expect(emit).toHaveBeenCalledWith(0, { title: paragraph, paragraph })
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).format.required).toEqual(['topic'])
    } finally { tap.close() }
  })

  it('refreshes the paragraph when a new focus has the same title', async () => {
    const initial = { title: 'Reviso el rodaje', paragraph: 'Comparo la luz de ambos planos.' }
    const changed = { title: initial.title, paragraph: 'Compruebo la reacción del personaje.' }
    const make = (section: typeof initial) => Response.json({ message: { content: JSON.stringify(section) } })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(make(initial)).mockResolvedValueOnce(make(changed)).mockResolvedValueOnce(make(changed))
    let time = 75_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => time)
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
    try {
      for (let batch = 0; batch < 3; batch++) {
        tap.push(0, chunk)
        await wait()
        time += 8_000
      }
      expect(emit.mock.calls).toEqual([[0, initial], [0, changed]])
    } finally {
      tap.close()
      clock.mockRestore()
    }
  })

  it('does not send even a bounded excerpt if the local model is unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => false)
    try {
      tap.push(0, chunk)
      await wait()
      expect(fetcher).not.toHaveBeenCalled()
      expect(emit).not.toHaveBeenCalled()
    } finally { tap.close() }
  })

  it.each([
    'Estoy actualizando los documentos del proyecto.',
    'Estoy revisando el diagnóstico de un paciente.',
    'Estoy revisando el correo privado ejemplo@example.com.',
    'Comparo la luz de la cafetería con la luz de la cafetería para elegir un plano.',
  ])('rejects public claims of external actions or private details', async (paragraph) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      message: { content: JSON.stringify({ paragraph }) },
    }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
    try {
      tap.push(0, chunk)
      await wait()
      expect(emit).not.toHaveBeenCalled()
    } finally { tap.close() }
  })

  it('does not publish after cancellation, even if a response arrives late', async () => {
    const fetcher = vi.fn(async () => {
      await wait()
      return Response.json({ message: { content: JSON.stringify({ title: 'Checking dates', paragraph: 'The reports cover different weeks.' }) } })
    })
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('en', emit, fetcher, async () => true)
    tap.push(0, chunk)
    tap.close()
    await wait()
    expect(emit).not.toHaveBeenCalled()
  })

  it('rejects raw echoes and deduplicates while an inference is in flight', async () => {
    const fetcher = vi.fn(async () => Response.json({
      message: { content: JSON.stringify({ title: 'Collection dates', paragraph: 'Compare the collection dates and the geographic scope.' }) },
    }))
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('en', emit, fetcher, async () => true)
    tap.push(0, chunk)
    tap.push(0, chunk)
    await wait()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(emit).not.toHaveBeenCalled()
    tap.close()
  })
})

describe('first-person public focus',()=>{
  it.each([
    'Continúa con la misma secuencia, verifica los clips que ya has guardado y completa el video sin generar nuevamente.',
    'Verifica los clips guardados antes de continuar.',
    'Hay que revisar las tomas anteriores.',
    'Reviso la secuencia y después descarga el archivo.',
    'Estoy revisando las tomas y ya terminé el video.',
    'Voy a descargar e instalar el modelo nuevo.',
    'Revisando las tomas para completar el corto.',
  ])('hides imperative, impersonal or unsupported external progress without retry: %s',async (paragraph)=>{
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json({ message:{ content:JSON.stringify({ paragraph }) } }))
    const emit=vi.fn()
    const tap=new LocalReasoningSummary('es-DO',emit,fetcher,async()=>true)
    try{
      tap.push(0,chunk)
      await wait()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(emit).not.toHaveBeenCalled()
    }finally{tap.close()}
  })
  it.each([
    'Estoy revisando las tomas para decidir cómo conservarlas.',
    'Voy a comprobar qué partes conviene conservar.',
    'Primero comparo el movimiento y la luz de los planos.',
    'Me pregunto cómo encajan las dos escenas.',
  ])('shows natural first-person focus without a generated imperative title: %s',async (paragraph)=>{
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json({ message:{ content:JSON.stringify({ title:'Continúa con el video',paragraph }) } }))
    const emit=vi.fn()
    const tap=new LocalReasoningSummary('es-DO',emit,fetcher,async()=>true)
    try{
      tap.push(0,chunk)
      await wait()
      expect(emit).toHaveBeenCalledWith(0,{ title:paragraph,paragraph })
      expect(fetcher).toHaveBeenCalledTimes(1)
    }finally{tap.close()}
  })
})

it.each([
  ['I am checking the timeline of the two scenes.',true],
  ['Check the timeline of the two scenes.',false],
  ['I am checking the timeline and have finished the video.',false],
] as const)('keeps natural English first-person focus and rejects unsupported status',async(paragraph,expected)=>{
  const fetcher=vi.fn<typeof fetch>(async()=>Response.json({ message:{ content:JSON.stringify({ paragraph }) } }))
  const emit=vi.fn()
  const tap=new LocalReasoningSummary('en',emit,fetcher,async()=>true)
  try{
    tap.push(0,chunk)
    await wait()
    expect(emit.mock.calls.length).toBe(expected?1:0)
    expect(fetcher).toHaveBeenCalledTimes(1)
  }finally{tap.close()}
})

it('reserves enough CPU output for complete escaped JSON instead of cutting off at 48 tokens', async () => {
  const paragraph = 'Actualmente estoy calculando rutas válidas evitando puntos prohibidos.'
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const budget = JSON.parse(String(init?.body)).options.num_predict
    return Response.json(budget < 96
      ? { done_reason: 'length', message: { content: '{"paragraph":"Actualmente estoy calculando rutas válidas' } }
      : { done_reason: 'stop', message: { content: JSON.stringify({ paragraph }) } })
  })
  const emit = vi.fn()
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledWith(0, { title: paragraph, paragraph })
  } finally { tap.close() }
})

it('accepts a short grammatical Spanish calculation focus without requiring filler words', async () => {
  const paragraph = 'Calculo rutas válidas evitando puntos prohibidos.'
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({ paragraph }) } }))
  const emit = vi.fn()
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).toHaveBeenCalledWith(0, { title: paragraph, paragraph })
  } finally { tap.close() }
})

it('renders a grounded structured Spanish focus without needing freeform first-person grammar', async () => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    message: { content: JSON.stringify({ action: 'calculo', focus: 'las combinaciones de dígitos distintos y múltiplos de siete' }) },
  }))
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, 'Count the distinct digit combinations, then check divisibility by seven without leading zero. '.repeat(5))
    await wait()
    expect(emit).toHaveBeenCalledWith(0, { title: 'Calculo las combinaciones de dígitos distintos y múltiplos de siete.', paragraph: 'Calculo las combinaciones de dígitos distintos y múltiplos de siete.' })
    expect(tap.diagnostics()).toMatchObject({ requested: 1, emitted: 1, rejected: 0 })
  } finally { tap.close() }
})

it.each([
  { action: 'compruebo', focus: 'el problema y la información' },
  { action: 'compruebo', focus: 'los datos del paciente@example.com' },
  { action: 'compruebo', focus: 'las claves privadas y el password: example-secret' },
  { action: 'descargo', focus: 'los recursos del proyecto' },
  { action: 'reviso', focus: 'la lista y después descarga el archivo' },
  { action: 'compruebo', focus: '¿Qué cambia la dirección de la luz?' },
  { action: 'compruebo', focus: 'Verificar la secuencia de operaciones asincrónicas' },
  { action: 'comparo', focus: 'comparar la precipitación mensual' },
])('never turns unsafe, unsupported or generic structured data into a public claim: %j', async (output) => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify(output) } }))
  const tap = new LocalReasoningSummary('es', emit, fetcher, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).not.toHaveBeenCalled()
    expect(tap.diagnostics()).toMatchObject({ requested: 1, emitted: 0, rejected: 1 })
  } finally { tap.close() }
})
it.each([
  ['contrasto', 'comparación entre método de conteo y enumeración exacta', 'Contrasto el método de conteo y enumeración exacta.'],
  ['verifico', 'comparación de condiciones de cancelación', 'Verifico la comparación de condiciones de cancelación.'],
  ['comparo', 'total de lluvia medido en cada mes', 'Comparo el total de lluvia medido en cada mes.'],
] as const)('adds only a grammatical article to a concrete bare noun phrase', async (action, focus, paragraph) => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({ action, focus }) } }))
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).toHaveBeenCalledWith(0, { title: paragraph, paragraph })
  } finally { tap.close() }
})

it.each([
  { action: 'verifico', focus: 'frase nominal concreta de 4 a 14 palabras, comienza con el, la, los, las, un, una' },
  { action: 'reviso', focus: 'pregunta indirecta que empieza con si, cómo, qué, sin signos de pregunta' },
  { paragraph: 'I am checking the current mental focus in first person singular, not an imperative.' },
])('rejects a public progress message that echoes its own formatting instructions', async (output) => {
  const locale = 'action' in output ? 'es-DO' : 'en'
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    message: { content: JSON.stringify(output) },
  }))
  const emit = vi.fn()
  const tap = new LocalReasoningSummary(locale, emit, fetcher, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).not.toHaveBeenCalled()
    expect(tap.diagnostics().rejected).toBe(1)
  } finally { tap.close() }
})

it('prefers a natural original public status anchored to the validated topic', async () => {
  const paragraph = 'Me llama la atención cómo cambian los intervalos de confianza.'
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    message: { content: JSON.stringify({ action: 'comparo', focus: 'los intervalos de confianza', paragraph }) },
  }))
  const emit = vi.fn()
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, chunk)
    await wait()
    expect(emit).toHaveBeenCalledWith(0, { title: paragraph, paragraph })
  } finally { tap.close() }
})


it('requests a specific public focus earlier, but never invents one from a tiny fragment', async()=>{
  const fetcher=vi.fn<typeof fetch>(async()=>Response.json({ message:{ content:JSON.stringify({ title:'Comparo los recuentos',paragraph:'Comparo los recuentos de las fuentes.' }) } }))
  const emit=vi.fn()
  const tap=new LocalReasoningSummary('es',emit,fetcher,async()=>true)
  try{
    tap.push(0,'Compare')
    await wait()
    expect(fetcher).not.toHaveBeenCalled()
    tap.push(0,' the count of observations reported by the two documents. Their date ranges differ slightly.')
    await wait()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(tap.diagnostics()).toMatchObject({ observedChunks:2,requested:1 })
  }finally{tap.close()}
})

describe('reliable initial public focus during local model prefill', () => {
  const publicGoal = 'Compara los costes eléctricos y el rendimiento de dos motores de refrigeración.'
  const result = () => Response.json({ message: { content: JSON.stringify({ topic: 'Comparación de consumo eléctrico y rendimiento de refrigeración' }) } })
  const reasoningResult = () => Response.json({ message: { content: JSON.stringify({ action: 'comparo', focus: 'el consumo energético y la eficiencia térmica' }) } })
  it('starts a real generated, compact public focus before the first reasoning token', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => result())
    const emit = vi.fn()
    const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {
      tap.seedPublicFocus(publicGoal)
      await wait()
      expect(fetcher).toHaveBeenCalledTimes(1)
      const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))
      expect(body.format.required).toEqual(['topic'])
      expect(body.messages[1].content).toContain(publicGoal)
      expect(emit).toHaveBeenCalledWith(0, { title: 'Enfoque inicial', paragraph: 'Comparación de consumo eléctrico y rendimiento de refrigeración' })
    } finally { tap.close() }
  })
  it('keeps a pending initial focus when the first reasoning block opens, but never after the turn stops', async () => {
    let release!: (value: Response) => void
    const fetcher = vi.fn<typeof fetch>(() => new Promise((resolve) => { release = resolve }))
    const emit = vi.fn(); const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {
      tap.seedPublicFocus(publicGoal); await wait()
      tap.push(2, chunk); release(result()); await wait()
      expect(emit).toHaveBeenCalledWith(2, { title: 'Enfoque inicial', paragraph: 'Comparación de consumo eléctrico y rendimiento de refrigeración' })
    } finally { tap.close() }
    const delayed = vi.fn<typeof fetch>(() => new Promise((resolve) => { release = resolve }))
    const after = vi.fn(); const second = new LocalReasoningSummary('es-DO', after, delayed, async () => true)
    second.seedPublicFocus(publicGoal); await wait(); second.close(); release(result()); await wait()
    expect(after).not.toHaveBeenCalled()
  })
  it.each(['Compara el diagnóstico de un paciente con los resultados del laboratorio.', 'Busca la contraseña: secretabcdef12345 en el archivo de configuración.', 'Envía un correo a persona@example.com con la información de la cuenta.'])('never uses private task details for the initial focus: %s', async (goal) => {
    const fetcher = vi.fn<typeof fetch>(async () => result()); const emit = vi.fn()
    const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {tap.seedPublicFocus(goal); await wait(); expect(fetcher).not.toHaveBeenCalled(); expect(emit).not.toHaveBeenCalled()}
    finally {tap.close()}
  })

  it('rejects a topic that claims an external result or merely recites the user instruction', async () => {
    for (const topic of ['Encontré una noticia reciente sobre energía solar', 'Busca una noticia reciente sobre energía solar en República Dominicana.', 'El objetivo es crear una página web para una cafetería']) {
      const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({ topic }) } }))
      const emit = vi.fn(); const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
      try { tap.seedPublicFocus('Busca una noticia reciente sobre energía solar en República Dominicana.'); await wait(); expect(emit).not.toHaveBeenCalled() }
      finally { tap.close() }
    }
  })
  it('accepts a validated late focus while the same model step is still running, without exposing raw reasoning', async () => {
    let release!: (value: Response) => void
    const fetcher = vi.fn<typeof fetch>(() => new Promise((resolve) => { release = resolve }))
    const emit = vi.fn(); const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {
      tap.push(0, chunk); await wait(); tap.end(0); release(reasoningResult()); await wait()
      expect(emit).toHaveBeenCalledWith(0, { title: 'Comparo el consumo energético y la eficiencia térmica.', paragraph: 'Comparo el consumo energético y la eficiencia térmica.' })
    } finally {tap.close()}
  })
})

describe('compact semantic updates after the initial objective', () => {
  const sample = 'Las maquinas fabrican tornillos pequenos y grandes. Comparar las tasas por grupo y la proporcion global cambia el resultado. '
  it('publishes a concrete generated nominal topic even without a valid action sentence', async () => {
    const emit = vi.fn()
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      message: { content: JSON.stringify({ topic: 'Tasas de produccion por grupo y proporcion global' }) },
    }))
    const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {
      tap.push(0, sample)
      await wait()
      expect(emit).toHaveBeenCalledWith(0, { title: 'Enfoque actual', paragraph: 'Tasas de produccion por grupo y proporcion global' })
      expect(tap.diagnostics()).toMatchObject({ emitted: 1, rejected: 0 })
    } finally { tap.close() }
  })
  it.each(['Problemas y detalles relevantes', 'Reparacion de un motor de video', 'Encontré tasas de produccion y proporcion global', 'Tasas de produccion y contrasena: secret-key'])('rejects unsupported or unsafe nominal topics: %s', async (topic) => {
    const emit = vi.fn()
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({ topic }) } }))
    const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
    try {
      tap.push(0, sample)
      await wait()
      expect(emit).not.toHaveBeenCalled()
    } finally { tap.close() }
  })
})

it.each([
  ['El grafico exige verificar la coherencia entre escalas y unidades. Los ejes y las etiquetas deben ser legibles.', 'Coherencia de las escalas en gr\u00e1ficos', true],
  ['The animation timeline and camera movement must remain consistent across scenes. Inspect the foreground and lighting.', 'Consistencia de la animaci\u00f3n y la c\u00e1mara', true],
  ['The Simpson paradox depends on different proportions. Check aggregated rates and comparison between each group.', 'Simpson is an example of paradox', false],
  ['El rendimiento debe compararse por grupo y volumen. Las diferencias se comprueban con proporciones.', 'Encontr\u00e9 un resultado exacto por grupo y volumen', false],
] as const)('checks multilingual topic grounding without displaying English or fabricated progress', async (sample, topic, accepted) => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({ topic }) } }))
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, sample)
    await wait()
    expect(emit.mock.calls.length).toBe(accepted ? 1 : 0)
  } finally { tap.close() }
})

it.each([
  ['Comparaci\u00f3n de intervalos de confianza y tama\u00f1o de la muestra', true],
  ['Comparaci\u00f3n de intervalos y tama\u00f1o de muestra', true],
  ['Muestra los intervalos de confianza y el tama\u00f1o', false],
  ['Intervalos de confianza y muestra los resultados', false],
] as const)('distinguishes the statistical noun muestra from an instruction', async (topic, accepted) => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({ topic }) } }))
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, 'La comparacion de los intervalos de confianza requiere una estimacion del error estadistico. El tamano de la muestra cambia la precision de ambos grupos.')
    await wait()
    expect(emit.mock.calls.length).toBe(accepted ? 1 : 0)
  } finally { tap.close() }
})

it('does not send medically private reasoning samples to the auxiliary local focus model', async () => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>()
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, 'El diagnostico de un paciente requiere analizar una serie de datos y antecedentes personales que no deben aparecer en un resumen.')
    await wait()
    expect(fetcher).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
    expect(tap.diagnostics().blockedSamples).toBe(1)
  } finally { tap.close() }
})
it('uses natural first-person language only when it matches the validated current topic', async () => {
  const emit = vi.fn()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ message: { content: JSON.stringify({
    topic: 'Consistencia de la animacion y movimiento de camara',
    paragraph: 'Me llama la atencion como cambia la animacion con el movimiento de camara.',
  }) } }))
  const tap = new LocalReasoningSummary('es-DO', emit, fetcher, async () => true)
  try {
    tap.push(0, 'La animacion debe mantener la consistencia entre escenas. Evaluar la camara y el movimiento de los personajes puede evitar errores posteriores.')
    await wait()
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledWith(0, { title: 'Me llama la atencion como cambia la animacion con el movimiento de camara.', paragraph: 'Me llama la atencion como cambia la animacion con el movimiento de camara.' })
  } finally { tap.close() }
})
