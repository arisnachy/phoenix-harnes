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

it('records a generated MP4 in the private host registry with exact hash and bytes',async()=>{
  const { saveWorkspaceVideo }=await import('../src/video-generation.ts')
  const { mkdtemp,readFile,rm,mkdir }=await import('node:fs/promises')
  const { tmpdir }=await import('node:os');const { join,basename }=await import('node:path');const { createHash }=await import('node:crypto')
  const root=await mkdtemp(join(tmpdir(),'phoenix-video-receipt-'));const home=join(root,'home');await mkdir(home)
  const old=process.env.DSH_HOME;process.env.DSH_HOME=home
  try{
    const bytes=Buffer.alloc(256);bytes.writeUInt32BE(12,0);bytes.write('ftyp',4)
    const path=await saveWorkspaceVideo(root,bytes)
    const receipt=JSON.parse(await readFile(join(home,'generated-media-receipts',basename(path)+'.json'),'utf8'))
    expect(receipt).toMatchObject({ kind:'phoenix-generated-video-v1',path,bytes:256,sha256:createHash('sha256').update(bytes).digest('hex') })
  }finally{if(old===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=old;await rm(root,{ recursive:true,force:true })}
})
