import { describe,expect,it } from 'vitest'
import { parseVideoBrief, isVideoMp4, parseNativeVideoAudio, parseH3ProductionDirections, applyH3SpanishVoiceDefault, preferNaturalH3Ending } from '../src/video-generation.ts'
describe('local H3 video contract',()=>{
  it('requires a storyboard and Spanish production prompt without arbitrary paths',()=>{
    expect(parseVideoBrief({ imagePrompt:'Personaje original',videoPrompt:'Dice hola' })).toEqual({ imagePrompt:'Personaje original',videoPrompt:'Dice hola' })
    expect(()=>parseVideoBrief({ imagePrompt:'Personaje',videoPrompt:'Hola',path:'C:/private' })).toThrow()
    expect(()=>parseVideoBrief({ imagePrompt:' ',videoPrompt:'Hola' })).toThrow()
  })
  it('rejects empty and mislabeled artifacts',()=>{
    expect(isVideoMp4(Buffer.from('not-an-mp4'))).toBe(false)
    expect(isVideoMp4(Buffer.from([0,0,0,12,102,116,121,112,105,115,111,109]))).toBe(true)
  })
})

it('keeps a declared speaker appearance with the native voice without inferring it', () => {
  const audio = { language: 'Spanish', voice: 'Natural Latin American voice', soundscape: 'Quiet room', music: 'N/A' }
  for (const speakerAppearance of ['adult-woman', 'adult-man', 'girl', 'boy']) {
    expect(parseNativeVideoAudio({ ...audio, speakerAppearance })).toEqual({ ...audio, speakerAppearance })
  }
  expect(parseNativeVideoAudio(audio)).toEqual(audio)
  expect(() => parseNativeVideoAudio({ ...audio, speakerAppearance: 'unknown-role' })).toThrow()
})

it('preserves ordered per-shot audio without admitting unrelated fields',()=>{
  const audio={ language:'Spanish',voice:'Warm voice',soundscape:'Rain and an eventual train',music:'N/A' }
  const shotAudio=[{ soundscape:'Gentle rain',music:'N/A' },{ soundscape:'Train arrives',music:'Short strings' }]
  expect(parseNativeVideoAudio({ ...audio,shotAudio })).toEqual({ ...audio,shotAudio })
  expect(()=>parseNativeVideoAudio({ ...audio,shotAudio:[{ soundscape:'Rain',music:'N/A',dialogue:'Extra' }] })).toThrow()
  expect(()=>parseNativeVideoAudio({ ...audio,shotAudio:[] })).toThrow()
})

it('records a generated MP4 in the private host registry with exact hash and bytes',async()=>{
  const { saveWorkspaceVideo }=await import('../src/video-generation.ts')
  const { mkdtemp,readFile,rm,mkdir }=await import('node:fs/promises')
  const { tmpdir }=await import('node:os');const { join,basename }=await import('node:path');const { createHash }=await import('node:crypto')
  const root=await mkdtemp(join(tmpdir(),'phoenix-video-receipt-'));const home=join(root,'home');await mkdir(home)
  const old=process.env.DSH_HOME;process.env.DSH_HOME=home
  try{
    const bytes=Buffer.alloc(256);bytes.writeUInt32BE(12,0);bytes.write('ftyp',4)
    const path=await saveWorkspaceVideo(root,bytes,'Spanish')
    const receipt=JSON.parse(await readFile(join(home,'generated-media-receipts',basename(path)+'.json'),'utf8'))
    expect(receipt).toMatchObject({ kind:'phoenix-generated-video-v1',path,bytes:256,sha256:createHash('sha256').update(bytes).digest('hex'),spokenLanguage:'Spanish' })
  }finally{if(old===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=old;await rm(root,{ recursive:true,force:true })}
})

it('retains rich cinematic style and voice descriptions across the full shared production contract',()=>{
  const visualStyle='Hand-drawn 2D anime, cel-shaded, mystery atmosphere; warm amber and sepia palette with deep soft shadows; '
    +"dim dusk watchmaker's shop interior lit by brass lamps; dust motes in light beams; cinematic framing with shallow depth of field; "
    +'consistent character designs, props and lighting across all shots.'
  expect(visualStyle.length).toBe(302)
  const voice='Warm Dominican Spanish, smooth conversational pace. '.repeat(8).trim()
  expect(parseH3ProductionDirections({ visualStyle,speakerVoices:[{ speaker:'Elena',voice }] })).toEqual({
    visualStyle,speakerVoices:[{ speaker:'Elena',voice }],
  })
  expect(parseH3ProductionDirections({ visualStyle:'Anime\nWarm amber',speakerVoices:[{ speaker:'Elena',voice:'Gentle\tLatin American' }] }))
    .toEqual({ visualStyle:'Anime Warm amber',speakerVoices:[{ speaker:'Elena',voice:'Gentle Latin American' }] })
  expect(()=>parseH3ProductionDirections({ visualStyle:'x'.repeat(801) })).toThrow(/visualStyle.*801.*800/)
  expect(()=>parseH3ProductionDirections({ speakerVoices:[{ speaker:'Elena',voice:'x'.repeat(481) }] })).toThrow(/voice.*481.*480/)
  expect(()=>parseH3ProductionDirections({ visualStyle:'anime [speaker: Elena]' })).toThrow(/visualStyle.*etiquetas/)
  expect(()=>parseH3ProductionDirections({ speakerVoices:[{ speaker:'Elena\nRamos',voice }] })).toThrow(/speaker.*control/)
})


it('defaults new Spanish voice cards to Latin American pronunciation without changing literal language',()=>{
  const audio={ language:'Spanish',voice:'Warm adult voice',soundscape:'Rain',music:'N/A' }
  const production={ speakerVoices:[{ speaker:'Elena',voice:'Clear adult female voice' },{ speaker:'Tomas',voice:'Older Dominican Spanish man' }] }
  const result=applyH3SpanishVoiceDefault(audio,production,'Haz un video en español')
  expect(result.nativeAudio?.language).toBe('Spanish')
  expect(result.nativeAudio?.voice).toContain('Latin American Spanish accent')
  expect(result.production.speakerVoices?.[0]?.voice).toContain('Latin American Spanish accent')
  expect(result.production.speakerVoices?.[1]?.voice).toBe('Older Dominican Spanish man')
  expect(()=>applyH3SpanishVoiceDefault({ ...audio,voice:'Castilian Spanish' },production,'Hazlo en español latino')).toThrow(/latinoamericano/)
  expect(applyH3SpanishVoiceDefault({ ...audio,voice:'Castilian Spanish' },production,'Quiero acento de España').nativeAudio?.voice).toBe('Castilian Spanish')
  expect(applyH3SpanishVoiceDefault({ ...audio,language:'French' },production,'En francés').nativeAudio?.voice).toBe(audio.voice)
})


it('natural ending permits flexibility without overriding explicit exact clocks',()=>{
  expect(preferNaturalH3Ending('Haz un corto de dos tomas',undefined)).toBe(true)
  expect(preferNaturalH3Ending('Exactamente doce segundos','natural')).toBe(false)
  expect(preferNaturalH3Ending('Exactamente diez segundos, no importa que se pase por segundos','natural')).toBe(true)
  expect(preferNaturalH3Ending('Make exactly ten seconds','natural')).toBe(false)
  expect(preferNaturalH3Ending('Haz un corto','exact')).toBe(false)
})

it('identifies the exact invalid video brief field and cause without disclosing its contents',()=>{
  expect(()=>parseVideoBrief({ imagePrompt:'Valid reference',videoPrompt:'' })).toThrow(/videoPrompt.*vacío/iu)
  expect(()=>parseVideoBrief({ imagePrompt:'',videoPrompt:'Valid script' })).toThrow(/imagePrompt.*vacío/iu)
  expect(()=>parseVideoBrief({ imagePrompt:'Valid reference' })).toThrow(/videoPrompt.*falta/iu)
  expect(()=>parseVideoBrief({ imagePrompt:'Valid reference',videoPrompt:42 })).toThrow(/videoPrompt.*texto/iu)
  expect(()=>parseVideoBrief({ imagePrompt:'Valid reference',videoPrompt:'ab' })).toThrow(/videoPrompt.*mínimo.*3/iu)
  expect(()=>parseVideoBrief({ imagePrompt:'Valid reference',videoPrompt:'X'.repeat(2501) })).toThrow(/videoPrompt.*2501.*2500/iu)
  expect(()=>parseVideoBrief({ imagePrompt:'abc\0def',videoPrompt:'Valid script' })).toThrow(/imagePrompt.*carácter nulo/iu)
})

it('casts age and personality once and preserves stable voices on episode replay', () => {
  const base = { speaker: 'Luz', voice: 'Soft Latin American Spanish', speakerAppearance: 'girl', ageYears: 8, actingStyle: 'comic' }
  const cast = (card: object) => parseH3ProductionDirections({ visualStyle: 'Anime', speakerVoices: [card] })
  expect(cast({ ...base, actingStyle: 'playful-cartoon' })).toEqual(cast({ ...base, actingStyle: 'playful' }))
  const plan = cast(base)
  expect(plan.speakerVoices?.[0]?.voice).toContain('Anime voice acting, girl, sounding age 8, playful timing')
  expect(parseH3ProductionDirections(plan)).toEqual(plan)
  expect(cast({ ...base, speakerAppearance: 'adult-man', ageYears: 64, actingStyle: 'serious' })
    .speakerVoices?.[0]?.voice).toContain('adult man, sounding age 64, deliberate rhythm')
  expect(() => cast({ ...base, ageYears: 32 })).toThrow()
  expect(() => cast({ ...base, actingStyle: 'constructor' })).toThrow()
})
