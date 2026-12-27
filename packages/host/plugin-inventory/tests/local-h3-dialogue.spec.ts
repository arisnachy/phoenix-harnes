import { expect, it, vi } from 'vitest'
import { verifyLocalH3Dialogue } from '../src/local-h3-dialogue.js'

const speech = vi.hoisted(() => ({ primary: 'La Luna ilumina el jardín.', fallback: undefined as string | { text: string; start: number; end: number } | undefined, receipt: undefined as unknown, independent: undefined as string | { text:string;tokenClock:readonly { token:string;start:number;end:number }[] } | undefined, calls: [] as number[] }))

vi.mock('../src/local-h3-independent-asr.ts',()=>({ resolveH3IndependentAsrDirectory:async()=>process.env.PHOENIX_H3_PARAKEET_DIR }))

vi.mock('node:child_process', () => ({
  execFile: (_cmd: string, args: string[], opts: { timeout: number }, done: (error: null, result: string) => void) => {
    speech.calls.push(opts.timeout)
    return {
      stdin: {
        on: vi.fn(),
        end: () => done(null, JSON.stringify(args.includes('parakeet') ? speech.independent ?? null : args.includes('large-v3') ? speech.fallback ?? null : args.includes('speech') ? speech.receipt ?? speech.primary : 'la Luna y Lumina el jardín.')),
      },
    }
  },
}))

it('checks continuous speech without VAD splits and holds uncertain extra words but rejects unsolicited dialogue', async () => {
  const clip = Buffer.from('0000ftypisom')
  const check = (line: string) => verifyLocalH3Dialogue(clip, line, 'Spanish', new AbortController().signal)
  expect(await check('La luna ilumina el jardín.')).toBe(true)
  expect(await check('La luna ilumina.')).toBe('review')
  expect(await check('')).toBe('review')
})


it('uses the second model for an unresolved discrepancy and holds extra words', async () => {
  const clip = Buffer.from('0000ftypisom')
  const check = () => verifyLocalH3Dialogue(clip, '¡Bienvenidos al show de Ken!', 'Spanish', AbortSignal.timeout(5000), 'Ken')
  try {
    speech.calls.length = 0
    speech.primary = 'Bienvenidos al Show de King.'
    expect(await check()).toBe('review')
    expect(speech.calls).toEqual([75_000, 90_000])
    speech.fallback = 'Bienvenidos al show de Ken.'
    expect(await check()).toBe(true)
    speech.fallback = undefined
    speech.primary = 'Bienvenidos al show de King, amigos.'
    expect(await check()).toBe('review')
    speech.primary = 'Bienvenidos al show para Ken.'
    expect(await check()).toBe('review')
  } finally { speech.primary = 'La Luna ilumina el jardín.'; speech.fallback = undefined; speech.calls.length = 0 }
})

it('keeps Dominican spelling disagreements without regenerating', async () => {
  const clip = Buffer.from('0000ftypisom')
  try {
    speech.primary = 'Esto se lo devía.'
    expect(await verifyLocalH3Dialogue(clip, '¡Esto se los debía!', 'Spanish', AbortSignal.timeout(5000))).toBe(true)
    speech.primary = 'Ya incendí las luces.'
    expect(await verifyLocalH3Dialogue(clip, '¡Ya encendí las luces!', 'Spanish', AbortSignal.timeout(5000))).toBe('review')
  } finally { speech.primary = 'La Luna ilumina el jardín.' }
})
it('rejects only corroborated blocks of added speech within a spoken take', async () => {
  const clip = Buffer.from('0000ftypisom')
  try {
    speech.primary = 'No han toque ven a tela, bienvenidos al show.'
    speech.fallback = 'No anter ve una tela, bienvenidos al show.'
    expect(await verifyLocalH3Dialogue(clip, 'Bienvenidos al show.', 'Spanish', AbortSignal.timeout(5000))).toBe(false)
    speech.fallback = 'Bienvenidos al show.'
    expect(await verifyLocalH3Dialogue(clip, 'Bienvenidos al show.', 'Spanish', AbortSignal.timeout(5000))).toBe('review')
  } finally { speech.primary = 'La Luna ilumina el jardín.'; speech.fallback = undefined }
})

it('rejects two corroborating reads of the wrong line without penalizing the regional false positive', async () => {
  const clip = Buffer.from('0000ftypisom')
  const check = (line: string) => verifyLocalH3Dialogue(clip, line, 'Spanish', AbortSignal.timeout(5000), 'Ken')
  try {
    speech.primary = 'Me la quedo yo, la calvicia se presume, no se esconde.'
    speech.fallback = 'Me la quedo yo. La calvicie se presume, no se esconde.'
    expect(await check('Me la quedo yo. La calvicie se presume, no se esconde.')).toBe(true)
    expect(await check('Hoy llegó un submarino de color verde al estudio.')).toBe(false)
    speech.fallback = undefined
    expect(await check('Hoy llegó un submarino de color verde al estudio.')).toBe('review')
  } finally { speech.primary = 'La Luna ilumina el jardín.'; speech.fallback = undefined }
})

it('reports real speech bounds only on an accepted native line', async () => {
  const clip = Buffer.from('0000ftypisom')
  const bounds = vi.fn()
  try {
    speech.receipt = { text: 'La luna ilumina el jardín.', start: 1.1, end: 2.7 }
    expect(await verifyLocalH3Dialogue(clip, 'La luna ilumina el jardín.', 'Spanish',
      AbortSignal.timeout(5000), undefined, bounds)).toBe(true)
    expect(bounds).toHaveBeenCalledExactlyOnceWith({ start: 1.1, end: 2.7 })
    speech.receipt = { text: 'La luna ilumina el jardín.', start: 4.9, end: 0.2 }
    expect(await verifyLocalH3Dialogue(clip, 'La luna ilumina el jardín.', 'Spanish',
      AbortSignal.timeout(5000), undefined, bounds)).toBe(true)
    expect(bounds).toHaveBeenCalledTimes(1)
  } finally { speech.receipt = undefined }
})


it('uses only the exact recognizer bounds and does not approve a disputed tail', async () => {
  const clip = Buffer.from('0000ftypisom')
  const bounds = vi.fn()
  const check = () => verifyLocalH3Dialogue(clip, 'La señal ya volvió.', 'es-DO', AbortSignal.timeout(5000), undefined, bounds)
  try {
    speech.receipt = { text: 'La señal ya volteó.', start: 0, end: 6.18 }
    speech.fallback = { text: 'La señal ya volvió.', start: 0.31, end: 5.4 }
    expect(await check()).toBe(true)
    expect(bounds).toHaveBeenCalledExactlyOnceWith({ start: 0.31, end: 5.4 })
    speech.fallback = { text: 'La señal ya volvió. Todavía falta una cosa.', start: 0, end: 6.18 }
    expect(await check()).toBe('review')
    expect(bounds).toHaveBeenCalledTimes(1)
  } finally { speech.receipt = undefined; speech.fallback = undefined }
})


it('uses an exact second timing only when the exact first transcript touches the retained cut', async () => {
  const clip = Buffer.from('0000ftypisom')
  const spoken = 'Le falta la lengua y las marcas están frescas.'
  const onVerified = vi.fn()
  const verify = () => verifyLocalH3Dialogue(clip, spoken, 'Spanish', AbortSignal.timeout(5000), 'Elena', onVerified, 5.92)
  try {
    speech.receipt = { text: spoken, start: 0, end: 6 }
    speech.fallback = { text: spoken, start: 0, end: 5.7 }
    expect(await verify()).toBe(true)
    expect(onVerified).toHaveBeenCalledExactlyOnceWith({ start: 0, end: 5.7 })
    speech.fallback = { text: spoken + ' Habla alguien más.', start: 0, end: 5.7 }
    expect(await verify()).toBe('review')
    speech.fallback = { text: spoken, start: 0, end: 6 }
    expect(await verify()).toBe('review')
    expect(onVerified).toHaveBeenCalledTimes(1)
  } finally { speech.receipt = undefined; speech.fallback = undefined }
})

it('distinguishes independently corroborated late speech from bad dialogue', async () => {
  const clip = Buffer.from('0000ftypisom')
  const late = vi.fn()
  const bounds = vi.fn()
  try {
    speech.receipt = { text: 'Nadie sube a la sonse, solo baja.', start: 1.48, end: 5.32 }
    speech.fallback = { text: 'Nadie sube a las once. Solo baja.', start: 1.28, end: 5.12 }
    const check = () => verifyLocalH3Dialogue(clip, 'Nadie sube a las once. Solo baja.', 'Spanish', AbortSignal.timeout(5000), 'Tomás', bounds, 4.75, late)
    expect(await check()).toBe(true)
    expect(late).toHaveBeenCalledExactlyOnceWith({ start: 1.28, end: 5.12 })
    late.mockClear()
    speech.receipt = { text: 'Nadie sube a la sonse, solo baja.', start: 1.48, end: 4.6 }
    bounds.mockClear()
    expect(await check()).toBe('review')
    expect(bounds).not.toHaveBeenCalled()
    expect(late).not.toHaveBeenCalled()
    speech.receipt = { text: 'Nadie sube a la sonse, solo baja.', start: 1.48, end: 5.32 }
    speech.fallback = { text: 'Nadie sube a las once. Solo baja.', start: 1.28, end: 4.4 }
    expect(await check()).toBe(true)
    expect(late).not.toHaveBeenCalled()
  } finally { speech.receipt = undefined; speech.fallback = undefined }
})

it('confirms a two-word literal that crosses the requested trim using both exact word clocks',async()=>{
  const late=vi.fn()
  try{
    speech.receipt={ text:'¿Qué extraño?',start:4.04,end:6.22 }
    speech.fallback={ text:'¡Qué extraño!',start:3.78,end:6.02 }
    await verifyLocalH3Dialogue(Buffer.from('0000ftypisom'),'Qué extraño','Spanish',AbortSignal.timeout(5000),'Mira',undefined,5.92,late)
    expect(late).toHaveBeenCalledExactlyOnceWith({ start:3.78,end:6.22 })
    late.mockClear()
    speech.fallback={ text:'Qué extraño',start:3.78,end:5.82 }
    expect(await verifyLocalH3Dialogue(Buffer.from('0000ftypisom'),'Qué extraño','Spanish',AbortSignal.timeout(5000),'Mira',undefined,5.92,late)).toBe(true)
    expect(late).not.toHaveBeenCalled()
  }finally{speech.receipt=undefined;speech.fallback=undefined}
})

it('preserves a corroborated natural interjection and full speech tail, but not other added words', async () => {
  const clip = Buffer.from('0000ftypisom')
  const late = vi.fn(), bounds = vi.fn()
  const verify = () => verifyLocalH3Dialogue(clip, 'Qué extraño', 'es', AbortSignal.timeout(5000), 'Mira', bounds, 5.92, late)
  try {
    speech.receipt = { text: 'Ah, que extraño.', start: 3.88, end: 6.4 }
    speech.fallback = { text: 'Ah, qué extraño.', start: 3.1, end: 6.14 }
    expect(await verify()).toBe('review')
    expect(late).toHaveBeenCalledExactlyOnceWith({ start: 3.1, end: 6.4 })
    expect(bounds).not.toHaveBeenCalled()
    speech.receipt = { text: 'Ah, qué extraño.', start: 2, end: 4.5 }
    speech.fallback = { text: 'Qué extraño.', start: 2.1, end: 4.35 }
    expect(await verify()).toBe(true)
    expect(bounds).toHaveBeenCalledExactlyOnceWith({ start: 2, end: 4.5 })
    speech.receipt = { text: 'Yo, qué extraño.', start: 2, end: 4.5 }
    speech.fallback = { text: 'Yo, qué extraño.', start: 2.1, end: 4.35 }
    expect(await verify()).toBe('review')
    expect(bounds).toHaveBeenCalledTimes(1)
  } finally { speech.receipt = undefined; speech.fallback = undefined }
})

it('uses a distinct recognizer to confirm unsolicited words even with a three-word script', async () => {
  vi.stubEnv('PHOENIX_H3_PARAKEET_DIR','test-model-dir')
  const clip=Buffer.from('0000ftypisom')
  const check=()=>verifyLocalH3Dialogue(clip,'No lo toques','Spanish',AbortSignal.timeout(5000),'Cientifico')
  try {
    speech.primary='Scientifico? No lo toques.'
    speech.fallback='Cientifico, no lo toques.'
    speech.independent='Cientifico. No lo toques.'
    expect(await check()).toBe(false)
    speech.independent='No lo toques.'
    expect(await check()).toBe('review')
    speech.independent=undefined
    expect(await check()).toBe('review')
  } finally {
    vi.unstubAllEnvs()
    speech.primary='La Luna ilumina el jardin.'
    speech.fallback=undefined
    speech.independent=undefined
  }
})

it('strict mode uses a configured independent voice reader only to break a disagreement, never assigns its timestamps',async()=>{
  vi.stubEnv('PHOENIX_H3_PARAKEET_DIR','test-model-dir')
  const clip=Buffer.from('0000ftypisom'), bounds=vi.fn(), evidence=vi.fn()
  const check=(limit?:number)=>verifyLocalH3Dialogue(clip,'Gracias, don Ramos, hasta luego','Spanish',AbortSignal.timeout(5000),
    'Lucia',bounds,limit,undefined,'strict-pronunciation',evidence)
  try {
    speech.calls.length=0
    speech.receipt={ text:'Gracias de un Ramos hasta luego',start:5.72,end:7.56 }
    speech.fallback={ text:'Gracias Don Ramos hasta luego',start:5.78,end:7.34 }
    speech.independent='Gracias, don Ramos, hasta luego'
    expect(await check()).toBe(true)
    expect(speech.calls).toEqual([75_000,90_000,45_000])
    expect(bounds).not.toHaveBeenCalled()
    expect(evidence).toHaveBeenLastCalledWith(expect.objectContaining({ third:speech.independent }))
    expect(await check(8)).toBe('review')
    speech.independent='Gracias, don Ramos, hasta mañana'
    expect(await check()).toBe('review')
    speech.calls.length=0
    speech.receipt=speech.fallback
    expect(await check(8)).toBe(true)
    expect(speech.calls).toEqual([75_000,90_000])
  }finally{
    vi.unstubAllEnvs()
    speech.receipt=undefined
    speech.fallback=undefined
    speech.independent=undefined
    speech.calls.length=0
  }
})

it('confirms a literal vowel substitution only when independent timed ears corroborate the same word', async()=>{
  vi.stubEnv('PHOENIX_H3_PARAKEET_DIR','test-model-dir')
  const clip=Buffer.from('0000ftypisom'), evidence=vi.fn()
  const actual=['Muchas','gracias','musita','Justo','lo','que','necesitaba']
  const words=actual.map((word,i)=>({ word,start:2+i*.55,end:2.4+i*.55 }))
  const timed={ text:actual.join(' '),start:words[0]!.start,end:words.at(-1)!.end,words }
  const clock=words.map(w=>({ token:' '+w.word,start:w.start+.06,end:w.end+.06 }))
  const check=(wanted:string)=>verifyLocalH3Dialogue(clip,wanted,'es-419',AbortSignal.timeout(5000),undefined,undefined,5.92,undefined,undefined,evidence)
  try{
    speech.receipt=timed
    speech.fallback={ text:'Hmm. '+timed.text,start:0,end:timed.end }
    speech.independent={ text:timed.text,tokenClock:clock }
    expect(await check('Muchas gracias, mocita. Justo lo que necesitaba.')).toBe(false)
    expect(evidence).toHaveBeenLastCalledWith(expect.objectContaining({ third:timed.text,thirdTokenClock:clock }))
    speech.independent={ text:timed.text,tokenClock:clock.map(t=>({ ...t,start:t.start+2,end:t.end+2 })) }
    expect(await check('Muchas gracias, mocita. Justo lo que necesitaba.')).toBe('review')
    speech.independent={ text:timed.text,tokenClock:clock }
    expect(await check('Muchas gracias, muzita. Justo lo que necesitaba.')).toBe('review')
    speech.independent=timed.text
    expect(await check('Muchas gracias, mocita. Justo lo que necesitaba.')).toBe('review')
  }finally{vi.unstubAllEnvs();speech.receipt=undefined;speech.fallback=undefined;speech.independent=undefined}
})

it('recognizes Latin American seseo using all three real timed readings while preserving the late speech margin',async()=>{
  vi.stubEnv('PHOENIX_H3_PARAKEET_DIR','test-model-dir')
  const wanted='Muchas gracias, mocita. Justo lo que necesitaba.'
  const actual=['Muchas','gracias','mosita','Justo','lo','que','necesitaba']
  const words=actual.map((word,i)=>({ word,start:2.45+i*.59,end:2.9+i*.59 }))
  const timed={ text:actual.join(' '),start:words[0]!.start,end:words.at(-1)!.end,words }
  const clock=words.map(w=>({ token:' '+w.word,start:w.start+.04,end:w.end+.04 }))
  const late=vi.fn(),bounds=vi.fn(),clip=Buffer.from('0000ftypisom')
  const check=(language:string,limit:number)=>verifyLocalH3Dialogue(clip,wanted,language,
    AbortSignal.timeout(5000),undefined,bounds,limit,late)
  try{
    speech.receipt={ ...timed,text:timed.text.replace('mosita','Mozita'),words:words.map(w=>({ ...w,word:w.word==='mosita'?'Mozita':w.word })) }
    speech.fallback=timed
    speech.independent={ text:timed.text,tokenClock:clock }
    expect(await check('es-419',5.92)).toBe('review')
    expect(late).toHaveBeenCalledExactlyOnceWith({ start:timed.start,end:timed.end+.04 })
    expect(bounds).not.toHaveBeenCalled()
    expect(await check('es-419',6.6)).toBe(true)
    expect(bounds).toHaveBeenCalledTimes(1)
    expect(await check('es-ES',6.6)).toBe('review')
    speech.independent={ text:timed.text.replace('mosita','musita'),tokenClock:clock }
    expect(await check('es-419',6.6)).toBe('review')
  }finally{vi.unstubAllEnvs();speech.receipt=undefined;speech.fallback=undefined;speech.independent=undefined}
})

it('never marks a single late exact read as safe; independent timed exact speech can retain its whole tail',async()=>{
  vi.stubEnv('PHOENIX_H3_PARAKEET_DIR','test-model-dir')
  const clip=Buffer.from('0000ftypisom'),bounds=vi.fn(),late=vi.fn(),evidence=vi.fn()
  const literal='Eso brilla. La maleta se está abriendo.'
  const heard=['Eso','brilla.','La','maleta','se','está','abriendo.']
  const times=[[1.9,2.7],[2.7,3.14],[4.22,5.02],[5.02,5.42],[5.42,5.54],[5.54,5.68],[5.68,6.12]]
  const words=heard.map((word,i)=>({ word,start:times[i]![0]!,end:times[i]![1]! }))
  const primaryWords=[{ word:'Esobrilla,',start:2.84,end:3.38 },...words.slice(2)]
  const clock=words.map((w,i)=>({ token:' '+w.word,start:w.start+.1,end:i===words.length-1?6.4:w.end+.1 }))
  try{
    speech.receipt={ text:'Esobrilla, la maleta se está abriendo.',start:2.84,end:6.34,words:primaryWords }
    const timed={ text:literal,start:1.9,end:6.12,words };speech.fallback=timed
    const check=()=>verifyLocalH3Dialogue(clip,literal,'es-419',AbortSignal.timeout(5000),'Tomas',bounds,5.92,late,undefined,evidence)
    speech.independent=undefined
    expect(await check()).toBe('review')
    expect(bounds).not.toHaveBeenCalled()
    expect(late).not.toHaveBeenCalled()
    speech.independent={ text:literal,tokenClock:clock }
    expect(await check()).toBe('review')
    expect(late).toHaveBeenCalledExactlyOnceWith({ start:1.9,end:6.4 })
    expect(bounds).not.toHaveBeenCalled()
    expect(evidence).toHaveBeenLastCalledWith(expect.objectContaining({ third:literal,thirdTokenClock:clock }))
  }finally{vi.unstubAllEnvs();speech.receipt=undefined;speech.fallback=undefined;speech.independent=undefined}
})

it('recovers a split word plus missing written accent only with two timed readings inside the retained cut',async()=>{
  vi.stubEnv('PHOENIX_H3_PARAKEET_DIR','test-model-dir')
  const clip=Buffer.from('0000ftypisom'),bounds=vi.fn()
  const text='Todavía hay tiempo.'
  const check=(end:number)=>verifyLocalH3Dialogue(clip,'Todavia hay tiempo.','Spanish',AbortSignal.timeout(5000),'Vera',bounds,end)
  try{
    speech.receipt={ text:'¿Toda vía y tiempo?',start:4.2,end:5.88 }
    const timed={ text,start:4.6,end:5.64,words:[{ word:'Todavía',start:4.6,end:5.14 },
      { word:'hay',start:5.14,end:5.3 },{ word:'tiempo.',start:5.3,end:5.64 }] }
    speech.fallback=timed
    speech.independent=undefined
    expect(await check(5.92)).toBe('review')
    speech.independent={ text,tokenClock:[{ token:' Todavía',start:4.48,end:5.28 },
      { token:' hay',start:5.28,end:5.6 },{ token:' tiempo',start:5.6,end:5.92 }] }
    expect(await check(5.8)).toBe('review')
    expect(bounds).not.toHaveBeenCalled()
    expect(await check(5.92)).toBe(true)
    expect(bounds).toHaveBeenCalledWith({ start:4.48,end:5.92 })
  }finally{vi.unstubAllEnvs();speech.receipt=undefined;speech.fallback=undefined;speech.independent=undefined}
})
