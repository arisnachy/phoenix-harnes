import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recentCapabilityReceipt } from '../src/local-capability-history.ts'

const human={type:'user/message',data:{source:{kind:'user'}}}
const chunk={type:'assistant/chunk',data:{}}
const name='local_video_generation'
const call=(id:string)=>({type:'tool/call',data:{name,callId:id}})
const good=(id:string)=>({type:'tool/result',data:{message:{source:{kind:'tool',callId:id}}}})
const denied=(id:string)=>({...good(id),data:{...good(id).data,error:{code:'TOOL_NOT_OFFERED'}}})
test('keeps a successful media receipt through thousands of reasoning chunks and several retry turns',()=>{
  const rows=[human,call('real'),good('real'),...Array(4000).fill(chunk),human,call('denied'),denied('denied'),
    ...Array(4000).fill(chunk),human,human,human]
  assert.equal(recentCapabilityReceipt(rows,name),true)
})
test('never treats a denied tool, a different tool or a receipt beyond the human-turn boundary as proof',()=>{
  assert.equal(recentCapabilityReceipt([human,call('denied'),denied('denied'),human],name),false)
  assert.equal(recentCapabilityReceipt([human,call('real'),good('real'),human],'image_generation'),false)
  assert.equal(recentCapabilityReceipt([human,call('real'),good('real'),...Array(13).fill(human)],name),false)
})