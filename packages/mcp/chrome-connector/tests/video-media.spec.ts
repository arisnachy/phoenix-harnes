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
