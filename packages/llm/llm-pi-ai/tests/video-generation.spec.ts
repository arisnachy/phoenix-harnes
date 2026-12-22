import { describe,expect,it } from 'vitest'
import { parseVideoBrief, isVideoMp4, parseNativeVideoAudio } from '../src/video-generation.ts'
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
