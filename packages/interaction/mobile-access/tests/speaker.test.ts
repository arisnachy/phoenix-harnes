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

test('lost audio resumes with the same bytes, no skipping, long answers retain their end',async()=>{
  const parts:string[]=[]
  const speaker=new MobileSpeaker(async function* (text){
    parts.push(text)
    yield { wav:Buffer.from([parts.length]),endPart:true }
  })
  const text='Hola. '+('Seguimos trabajando con precisión. '.repeat(140))+'Fin.'
  try{
    speaker.start('device',text)
    assert.equal(speaker.canResumeStart('device'),true)
    await new Promise(resolve=>setTimeout(resolve,5))
    const first=speaker.next('device',0)
    assert.equal(first.kind,'audio')
    assert.equal(speaker.canResumeStart('device'),false)
    assert.deepEqual(speaker.next('device',0),first)
    assert.throws(()=>speaker.next('device',3))
    assert.equal(speaker.next('device',1).kind,'audio')
    assert.throws(()=>speaker.next('device',0))
    assert.equal(speaker.next('other',0).kind,'idle')
    for(let i=2;i<142;i++){
      while(speaker.next('device',i).kind==='pending')await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.equal(parts.join(' '),text)
    assert.equal(speaker.next('device',142).kind,'done')
  }finally{speaker.close()}
})

test('emoji stay in chat, negotiated batches stop at WAV boundaries and replay exactly',async()=>{
  const heard:string[]=[]
  const speaker=new MobileSpeaker(async function* (text){
    heard.push(text)
    yield { wav:Buffer.from([1]),endPart:false }
    yield { wav:Buffer.from([2]),endPart:true }
  })
  speaker.start('a','¡Hola! 😊 ¿Cómo estás? 🔥')
  await new Promise(resolve=>setTimeout(resolve,0))
  assert.deepEqual(heard,['¡Hola!','¿Cómo estás?'])
  const first=speaker.next('a',0,true)
  assert.deepEqual(first,{kind:'audio',wav:'AQI=',sequence:0,endPart:true})
  assert.deepEqual(speaker.next('a',0,true),first)
  assert.equal(speaker.next('a',1,true).kind,'audio')
  assert.equal(speaker.next('a',2,true).kind,'done')
  speaker.close()
})
