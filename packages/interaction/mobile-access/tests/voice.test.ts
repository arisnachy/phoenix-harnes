import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { writeFile, mkdtemp, unlink, rmdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'

test('Windows Fish mobile sink preserves each PCM WAV without playing it', { skip: process.platform !== 'win32', timeout: 12000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phoenix-mobile-fish-'))
  const path = join(dir,'test.wav')
  const config = join(dir,'voice.json')
  const wav = Buffer.alloc(32044)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8,4)
  wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16)
  wav.writeUInt16LE(1,20)
  wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(16000,24)
  wav.writeUInt32LE(32000,28)
  wav.writeUInt16LE(2,32)
  wav.writeUInt16LE(16,34)
  wav.write('data',36)
  wav.writeUInt32LE(32000,40)
  await writeFile(path,wav)
  const asset = { path, sha256:createHash('sha256').update(wav).digest('hex') }
  const assets = Object.fromEntries(['exe','model','tokenizer','reference','laugh'].map(k => [k,asset]))
  await writeFile(config,JSON.stringify({ assets,referenceText:'Fixture' }))
  const daemon = fileURLToPath(new URL('../../../voice/voice-local/runtime/fish-s2-daemon.mjs',import.meta.url))
  const child = spawn(process.execPath,[daemon,config,'--mobile-audio'],{ windowsHide:true })
  const id = randomUUID()
  const chunks: Buffer[] = []
  let complete = false
  try {
    for await (const line of createInterface({ input:child.stdout })) {
      const frame = JSON.parse(line)
      if (frame.type === 'ready') {
        child.stdin.write(JSON.stringify({ type:'speak',language:'es',id,parts:[{ kind:'laugh' }] }) + '\n')
        continue
      }
      assert.equal(frame.id,id)
      if (frame.type === 'done') { complete = true; break }
      assert.equal(frame.type,'audio')
      assert.equal(frame.sequence,chunks.length)
      chunks.push(Buffer.from(frame.wav,'base64'))
      assert.equal(frame.endPart,chunks.length === 3)
    }
    assert.ok(complete)
    assert.deepEqual(Buffer.concat(chunks),wav)
  } finally {
    child.stdin.end()
    child.kill()
    await unlink(config)
    await unlink(path)
    await rmdir(dir)
  }
})
