import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localFish } from '../src/fish.ts'
test('local Fish adapter emits only ordered frames for the active utterance',async()=>{
  const code='console.log(JSON.stringify({type:"ready"}));require("readline").createInterface({input:process.stdin}).on("line",line=>{const m=JSON.parse(line);console.log(JSON.stringify({type:"audio",id:m.id,sequence:0,endPart:true,wav:Buffer.from("wav").toString("base64")}));console.log(JSON.stringify({type:"done",id:m.id}));});'
  const synth=localFish(process.execPath,['-e',code],3000)
  const parts=[]
  for await(const chunk of synth('Hola.',new AbortController().signal)) parts.push(chunk)
  assert.deepEqual(parts,[{ wav:Buffer.from('wav'),endPart:true }])
})
