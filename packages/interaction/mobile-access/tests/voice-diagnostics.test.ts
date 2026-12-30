import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MobileVoiceDiagnostics } from '../src/voice-diagnostics.ts'
test('records only stages and rejects false success, never transcript or PCM',async()=>{
  const d=new MobileVoiceDiagnostics()
  await d.trace({ kind:'voice.start' },async()=>({ status:'listening',token:'PRIVATE' }))
  await d.trace({ kind:'voice.frame',end:false },async()=>({ status:'receiving' }))
  await d.trace({ kind:'voice.frame',end:true },async()=>({ status:'queued',text:'PRIVATE' }))
  await d.trace({ kind:'voice.speak' },async()=>({ status:'speaking' }))
  await d.trace({ kind:'voice.next' },async()=>({ kind:'audio',wav:'PRIVATE' }))
  await d.trace({ kind:'voice.next' },async()=>({ kind:'error' }))
  const state=d.snapshot()
  assert.equal(state.started,1);assert.equal(state.submitted,1);assert.equal(state.audioChunks,1);assert.equal(state.failed,1)
  assert.equal(state.lastFailure,'voice.synthesis');assert.ok(!JSON.stringify(state).includes('PRIVATE'))
  await assert.rejects(d.trace({ kind:'voice.start' },async()=>{throw Error('PRIVATE')}))
  assert.equal(d.snapshot().lastFailure,'voice.start');assert.ok(!JSON.stringify(d.snapshot()).includes('PRIVATE'))
})
