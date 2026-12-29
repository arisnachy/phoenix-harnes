import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCommand } from '../src/protocol.ts'
import { VoiceFrames } from '../src/frames.ts'

test('isolates device audio, rejects reordered frames and drops interrupted speech', () => {
  let now = 0
  const frames = new VoiceFrames(() => now)
  const pcm = Buffer.alloc(3200,1).toString('base64')
  const start = { kind:'voice.frame' as const, stream:'sample01', sequence:0, pcm, end:false }
  assert.deepEqual(parseCommand(start), start)
  for (const change of [{ sequence:-1 },{ end:0 },{ pcm:'invalid' },{ pcm:pcm.repeat(10) },{ path:'file' }]) {
    assert.throws(() => parseCommand({ ...start,...change }))
  }
  assert.equal(frames.accept('a',start),undefined)
  const next = { ...start, sequence:1, end:true }
  assert.throws(() => frames.accept('b',next))
  assert.throws(() => frames.accept('a',{ ...start, sequence:3 }))
  assert.equal(frames.accept('a',next)?.length,6400)
  assert.throws(() => frames.accept('a',next))
  frames.accept('a',start)
  frames.cancel('a')
  assert.throws(() => frames.accept('a',next))
  frames.accept('a',start)
  now += 12000
  assert.throws(() => frames.accept('a',next))
})

test('note and live-call frames cannot be mixed in the same stream',()=>{
  const frames=new VoiceFrames()
  const pcm=Buffer.alloc(3200).toString('base64')
  const note={ kind:'voice.note' as const,stream:'voice001',sequence:0,pcm,end:false }
  assert.deepEqual(parseCommand(note),note)
  frames.accept('a',note)
  assert.throws(()=>frames.accept('a',{ ...note,kind:'voice.frame',sequence:1,end:true }))
  assert.equal(frames.accept('a',{ ...note,sequence:1,end:true })?.length,6400)
})
