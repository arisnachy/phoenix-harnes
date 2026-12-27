import { describe, expect, it, vi, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { videoFrameTimes, videoMediaInput } from '../src/video-media.ts'

afterEach(() => vi.unstubAllEnvs())

describe('User-authorized media analysis', () => {
  it('chooses deterministic timestamps only within actual media duration', () => {
    expect(videoFrameTimes(12, 4)).toEqual([1.5, 4.5, 7.5, 10.5])
    expect(videoFrameTimes(0.5, 8)).toEqual([0.25])
    expect(videoFrameTimes(0, 6)).toEqual([])
    expect(videoFrameTimes(20, 9)).toEqual([])
    expect(videoFrameTimes(Infinity, 3)).toEqual([])
  })

  it('rejects arbitrary local media until a user-approved directory is configured', async () => {
    const dir=mkdtempSync(join(tmpdir(),'phoenix-media-regression-'))
    const other=mkdtempSync(join(tmpdir(),'phoenix-media-unapproved-'))
    const path=join(dir,'sample.webm')
    try {
      writeFileSync(path,Buffer.alloc(256))
      vi.stubEnv('PHOENIX_VIDEO_ALLOWED_DIRS','')
      await expect(videoMediaInput(path)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
      vi.stubEnv('PHOENIX_VIDEO_ALLOWED_DIRS',other)
      await expect(videoMediaInput(path)).rejects.toThrow('VIDEO_FILE_NOT_APPROVED')
      vi.stubEnv('PHOENIX_VIDEO_ALLOWED_DIRS',dir)
      await expect(videoMediaInput(path)).resolves.toMatchObject({ source:'approved-local-file' })
      await expect(videoMediaInput(join(dir,'private.txt'))).rejects.toThrow('VIDEO_FILE_NOT_APPROVED')
    } finally {
      rmSync(dir,{ recursive:true,force:true })
      rmSync(other,{ recursive:true,force:true })
    }
  })
  it('automatically recognizes a hash-bound Phoenix generated artifact but not a modified or unrelated file',async()=>{
    const project=mkdtempSync(join(tmpdir(),'phoenix-own-output-'))
    const folder=join(project,'.artifacts','generated-videos')
    const registry=join(project,'private-host','generated-media-receipts')
    const name='minimax-h3-314ae2c9-c7b0-4348-929d-bab50e346e25.mp4'
    const path=join(folder,name)
    const bytes=Buffer.alloc(256,7)
    try{
      mkdirSync(folder,{ recursive:true });mkdirSync(registry,{ recursive:true });writeFileSync(path,bytes)
      vi.stubEnv('DSH_HOME',join(project,'private-host'))
      vi.stubEnv('PHOENIX_VIDEO_ALLOWED_DIRS','')
      await expect(videoMediaInput(path)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
      writeFileSync(join(registry,name+'.json'),JSON.stringify({ kind:'phoenix-generated-video-v1',path,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex') }))
      await expect(videoMediaInput(path)).resolves.toMatchObject({ source:'approved-local-file' })
      const digest=createHash('sha256').update(bytes).digest('hex')
      const legacy=join(registry,name+'.language.json')
      writeFileSync(legacy,JSON.stringify({ kind:'phoenix-generated-video-language-v1',path,sha256:digest,spokenLanguage:'Spanish' }))
      await expect(videoMediaInput(path)).resolves.toMatchObject({ spokenLanguage:'Spanish' })
      writeFileSync(legacy,JSON.stringify({ kind:'phoenix-generated-video-language-v1',path,sha256:'a'.repeat(64),spokenLanguage:'Japanese' }))
      await expect(videoMediaInput(path)).resolves.not.toHaveProperty('spokenLanguage')
      writeFileSync(path,Buffer.alloc(256,8))
      await expect(videoMediaInput(path)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
    }finally{rmSync(project,{ recursive:true,force:true })}
  })
})

it('recognizes only a sealed H3 candidate in the configured production root, never the entire drive',async()=>{
  const base=mkdtempSync(join(tmpdir(),'phoenix-candidate-proof-'))
  const home=join(base,'phoenix-home'),root=join(base,'video-root')
  const episode='a'.repeat(32),attempt='b494334a-ca53-4dad-aa32-a41b94cb68f0',revision='d'.repeat(64)
  const folder=join(root,'phoenix-niko-production-v1',episode)
  const sealed=join(folder,'h3-receipts-v1','attempts',attempt)
  const worker=join(folder,'renders',attempt)
  const video=join(sealed,'video.mp4'),manifest=join(sealed,'candidate','manifest.json')
  const bytes=Buffer.alloc(256,7),sha=createHash('sha256').update(bytes).digest('hex')
  const candidate={ attemptId:attempt,planSha:revision,ordinal:1,shotId:'shot-1',video:{ sha,bytes:bytes.length },latent:{ sha:'c'.repeat(64),bytes:1000 } }
  const record={ candidate,candidateSha:createHash('sha256').update(JSON.stringify(candidate)).digest('hex') }
  const workerRecord={ attemptId:attempt,episodeId:episode,shotId:'shot-1',planRevisionSha:revision,status:'candidate',video:{ sha,bytes:bytes.length } }
  try{
    mkdirSync(home,{ recursive:true });mkdirSync(join(sealed,'candidate'),{ recursive:true });mkdirSync(worker,{ recursive:true })
    writeFileSync(join(home,'video-ref2va-root.txt'),root);writeFileSync(video,bytes)
    vi.stubEnv('PHOENIX_HOME',home);vi.stubEnv('PHOENIX_VIDEO_ALLOWED_DIRS','')
    await expect(videoMediaInput(video)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
    writeFileSync(manifest,JSON.stringify(record))
    await expect(videoMediaInput(video)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
    writeFileSync(join(worker,'candidate.json'),JSON.stringify(workerRecord))
    await expect(videoMediaInput(video)).resolves.toMatchObject({ source:'approved-local-file' })
    const unrelated=join(root,'unrelated.mp4');writeFileSync(unrelated,bytes)
    await expect(videoMediaInput(unrelated)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
    writeFileSync(join(worker,'candidate.json'),JSON.stringify({ ...workerRecord,planRevisionSha:'f'.repeat(64) }))
    await expect(videoMediaInput(video)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
    writeFileSync(join(worker,'candidate.json'),JSON.stringify(workerRecord))
    writeFileSync(video,Buffer.alloc(256,8))
    await expect(videoMediaInput(video)).rejects.toThrow('VIDEO_ALLOWED_DIRS_NOT_CONFIGURED')
  }finally{rmSync(base,{ recursive:true,force:true })}
})


it('measures the actual decoded mono PCM window rather than claiming the requested length',async()=>{
  const { decodedPcmWindowSeconds }=await import('../src/video-media.ts')
  const wav=Buffer.alloc(44+32000)
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16)
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28)
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(32000,40)
  expect(decodedPcmWindowSeconds(wav)).toBe(1)
  expect(decodedPcmWindowSeconds(wav.subarray(0,200))).toBeUndefined()
  wav.writeUInt16LE(2,22)
  expect(decodedPcmWindowSeconds(wav)).toBeUndefined()
})
