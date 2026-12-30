import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectProgress } from '../src/progress.ts'
test('projects only an explicit public summary from the current turn and observed activity',()=>{
  const e=[
    { seq:1,type:'turn/start',data:{ turn:'a' } },
    { seq:2,type:'assistant/chunk',data:{ turn:'a',chunk:{ type:'reasoning-delta',text:'SECRET',publicSummary:{ title:'bad',paragraph:'SECRET' } } } },
    { seq:3,type:'assistant/chunk',data:{ turn:'a',chunk:{ type:'reasoning-delta',text:'',publicSummary:{ title:'Fuentes',paragraph:'Revisé los documentos disponibles.' } } } },
    { seq:4,type:'tool/call',data:{ turn:'a',name:'web_search',arguments:'PRIVATE',callId:'c' } },
  ]
  const p=projectProgress(e,'running')
  assert.deepEqual(p,{ activity:'searching',operations:1,summary:{ title:'Fuentes',paragraph:'Revisé los documentos disponibles.' } })
  assert.ok(!JSON.stringify(p).includes('PRIVATE'))
  assert.ok(!JSON.stringify(p).includes('SECRET'))
  assert.deepEqual(projectProgress([...e,{ seq:5,type:'turn/start',data:{ turn:'b' } }],'running'),{ activity:'preparing',operations:0 })
  assert.deepEqual(projectProgress(e,'idle'),{ activity:'idle',operations:1 })
})


test('reports tool discovery as measured activity, not invented research or reasoning',()=>{
  assert.deepEqual(projectProgress([{ type:'turn/start',data:{ turn:1 } },{ type:'tool/call',data:{ turn:1,name:'tool_search',callId:'c' } }],'running'),
    { activity:'searching-tools',operations:1 })
})


test('does not carry a discarded summary through retry of the same step',()=>{
  const e=[
    { seq:1,type:'turn/start',data:{ turn:1 } },
    { seq:2,type:'step/start',data:{ turn:1,step:1 } },
    { seq:3,type:'assistant/chunk',data:{ turn:1,step:1,chunk:{ type:'reasoning-delta',text:'',publicSummary:{ title:'Avance',paragraph:'Una hipótesis descartada.' } } } },
    { seq:4,type:'llm/retry',data:{ turn:1,step:1 } },
  ]
  assert.deepEqual(projectProgress(e,'running'),{ activity:'thinking',operations:0 })
})
