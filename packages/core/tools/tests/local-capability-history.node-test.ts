import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recentCapabilityReceipt, recentSessionNumericTools } from '../src/local-capability-history.ts'

const human={ type:'user/message',data:{ source:{ kind:'user' } } }
const chunk={ type:'assistant/chunk',data:{} }
const name='local_video_generation'
const call=(id:string)=>({ type:'tool/call',data:{ name,callId:id } })
const good=(id:string)=>({ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:id } } } })
const denied=(id:string)=>({ ...good(id),data:{ ...good(id).data,error:{ code:'TOOL_NOT_OFFERED' } } })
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
const factory='phoenix_tool_factory'
const factoryCall=(id:string,operation:string,recipe:string)=>({ type:'tool/call',data:{ name:factory,callId:id,
  arguments:JSON.stringify({ operation,payload:{ id:recipe } }) } })
const factoryResult=(id:string,value:unknown,isError=false)=>({ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:id },
  content:[{ type:'tool-result',isError,content:[{ type:'text',text:JSON.stringify(value) }] }] } } })
const createReceipt=(id:string)=>({ id,fixturesPassed:3,deterministic:true,persistent:false,externalPermissions:false })
test('recognizes exact successful temporary numeric recipe receipts and ignores lists or unrelated tools',()=>{
  const rows=[human,factoryCall('create','create','restock'),factoryResult('create',createReceipt('restock')),
    ...Array(500).fill(chunk),human,factoryCall('list','list','fake'),factoryResult('list',createReceipt('fake')),
    factoryCall('mismatch','create','other'),factoryResult('mismatch',createReceipt('unrelated')),
    factoryCall('denied','create','lost'),factoryResult('denied',createReceipt('lost'),true),human]
  assert.deepEqual(recentSessionNumericTools(rows),['restock'])
})
test('newer removal revokes the historical hint, and new creation restores it',()=>{
  const base=[human,factoryCall('c','create','restock'),factoryResult('c',createReceipt('restock'))]
  const removed=[...base,factoryCall('r','remove','restock'),factoryResult('r',{ id:'restock',removed:true })]
  assert.deepEqual(recentSessionNumericTools(removed),[])
  assert.deepEqual(recentSessionNumericTools([...removed,factoryCall('again','create','restock'),factoryResult('again',createReceipt('restock'))]),['restock'])
  assert.deepEqual(recentSessionNumericTools([...base,...Array(13).fill(human)]),[])
})

test('only accepts exact legacy or structured bounded receipts and rejects ambiguous duplicate results', () => {
  const legacy = { type: 'tool/call', data: { name: factory, callId: 'old',
    arguments: JSON.stringify({ operation: 'create', input_json: JSON.stringify({ id: 'legacy' }) }) } }
  const rows = [human, legacy, factoryResult('old', createReceipt('legacy')),
    factoryCall('ext', 'create', 'external'), factoryResult('ext', { ...createReceipt('external'), externalPermissions: true }),
    factoryCall('persist', 'create', 'persistent'), factoryResult('persist', { ...createReceipt('persistent'), persistent: true }),
    factoryCall('two', 'create', 'ambiguous'), factoryResult('two', createReceipt('ambiguous')),
    factoryResult('two', createReceipt('ambiguous')), human]
  assert.deepEqual(recentSessionNumericTools(rows), ['legacy'])
})
