import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ResidentTts } from '../src/resident-tts.ts'
test('keeps a local synthesizer warm across voice turns, with scoped ordered output',async()=>{
  const code='let n=0;console.log(JSON.stringify({type:"ready"}));require("readline").createInterface({input:process.stdin}).on("line",line=>{const m=JSON.parse(line);console.log(JSON.stringify({type:"audio",id:m.id,sequence:0,endPart:true,wav:Buffer.from(String(++n)).toString("base64")}));console.log(JSON.stringify({type:"done",id:m.id}));});'
  const worker=new ResidentTts(process.execPath,['-e',code],3000)
  try{
    worker.warm()
    await new Promise(resolve=>setTimeout(resolve,100))
    const a=[];for await(const f of worker.synthesize('Uno',new AbortController().signal))a.push(f.wav.toString())
    const b=[];for await(const f of worker.synthesize('Dos',new AbortController().signal))b.push(f.wav.toString())
    assert.deepEqual(a,['1']);assert.deepEqual(b,['2'])
  }finally{worker.close()}
})
