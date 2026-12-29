import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MobileSpeech } from '../src/speech.ts'

test('transcribes only completed explicitly scoped audio and enqueues the exact text', async () => {
  const observed: Buffer[] = []
  const sent: string[] = []
  const voice = new MobileSpeech(async (pcm) => {
    observed.push(pcm)
    return 'Hola, Fénix.'
  })
  const frame = { kind:'voice.frame' as const, stream:'voice001', sequence:0, pcm:Buffer.alloc(3200,1).toString('base64'), end:false }
  const send = async (text:string) => { sent.push(text); return { status:'queued' } }
  assert.deepEqual(await voice.accept('a',frame,()=>true,send),{ status:'receiving' })
  assert.equal(observed.length,0)
  assert.deepEqual(await voice.accept('a',{ ...frame,sequence:1,end:true },()=>true,send),{ status:'queued',text:'Hola, Fénix.' })
  assert.equal(observed[0]?.length,6400)
  assert.deepEqual(sent,['Hola, Fénix.'])
  await assert.rejects(voice.accept('b',frame,()=>false,send))
})

test('cancel or revoked scope stops a pending recognition result before chat admission',async()=>{
  let finish: (text:string)=>void = () => {}
  let allowed = true
  const sent: string[] = []
  const voice = new MobileSpeech(async () => new Promise<string>((resolve) => {finish=resolve}))
  const frame = { kind:'voice.frame' as const, stream:'voice001', sequence:0, pcm:Buffer.alloc(3200,1).toString('base64'), end:true }
  const send = async (text:string) => {sent.push(text); return { status:'queued' }}
  const work = voice.accept('a',frame,()=>allowed,send)
  voice.cancel('a')
  finish('do not send')
  await assert.rejects(work)
  const next = voice.accept('a',frame,()=>allowed,send)
  allowed=false
  finish('revoked')
  await assert.rejects(next)
  assert.deepEqual(sent,[])
})
