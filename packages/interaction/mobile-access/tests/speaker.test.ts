import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MobileSpeaker } from '../src/speaker.ts'
test('voice output is scoped, streamed in order and immediately cleared on cancel',async()=>{
  const speaker=new MobileSpeaker(async function* (text){assert.equal(text,'Hola');yield { wav:Buffer.from([1,2]),endPart:false };yield { wav:Buffer.from([3,4]),endPart:true }})
  speaker.start('a','Hola')
  await new Promise(resolve=>setTimeout(resolve,0))
  assert.equal(speaker.next('a').kind,'audio')
  assert.equal(speaker.next('b').kind,'idle')
  speaker.cancel('a')
  assert.deepEqual(speaker.next('a'),{ kind:'idle' })
  speaker.close()
})
