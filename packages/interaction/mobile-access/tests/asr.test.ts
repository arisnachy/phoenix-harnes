import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LocalAsr } from '../src/asr.ts'

test('uses bounded binary PCM, retains a warm recognizer and cancels without publishing',async()=>{
  const script = [
    'let n=0;let q=Buffer.alloc(0);console.log(JSON.stringify({ready:true,load_ms:0}));',
    'process.stdin.on("data",b=>{q=Buffer.concat([q,b]);while(q.length>=4){let len=q.readUInt32LE(0);if(q.length<len+4)return;',
    'q=q.subarray(len+4);console.log(JSON.stringify({text:String(++n)+":"+len,decode_ms:1}));}});',
  ].join('')
  const asr = new LocalAsr(process.execPath,['-e',script],{ timeoutMs:3000 })
  try {
    asr.warm()
    await new Promise(resolve=>setTimeout(resolve,100))
    const pcm = Buffer.alloc(640)
    assert.equal(await asr.recognize(pcm,new AbortController().signal),'1:640')
    assert.equal(await asr.recognize(pcm,new AbortController().signal),'2:640')
    await assert.rejects(asr.recognize(Buffer.alloc(639),new AbortController().signal))
  } finally { asr.close() }
  const slow = new LocalAsr(process.execPath,['-e','console.log(JSON.stringify({ready:true}));process.stdin.resume()'],{ timeoutMs:3000 })
  try {
    const controller=new AbortController()
    const pending=slow.recognize(Buffer.alloc(640),controller.signal)
    controller.abort()
    await assert.rejects(pending)
  } finally { slow.close() }
})
