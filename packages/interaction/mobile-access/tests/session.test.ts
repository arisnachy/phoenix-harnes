import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionDispatch } from '../src/session-dispatch.ts'
import { createUserMessage } from '../../../llm/llm/src/message.ts'

test('projects only visible text, steers running work and refuses cross-session access', async () => {
  const actions: string[] = []
  const events = [
    { seq: 1, type: 'user/message', data: createUserMessage({ source: { kind:'user' }, content:[{ type:'text',text:'old' }] }) },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type:'reasoning', text:'hidden' }, { type:'text',text:'public' }] } } },
    { seq: 3, type: 'user/message', data: { source: { kind:'plugin' }, content: [{ type:'text',text:'internal' }] } },
    { seq: 4, type: 'tool/result', data: { secret:'internal' } },
  ]
  const agent = {
    id: 's', status: 'running', session: { events, surface: { nodes: [2,3,4] } },
    followup: () => actions.push('followup'), steer: () => actions.push('steer'), cancel: () => actions.push('stop'),
  }
  const run = sessionDispatch('workspace', () => agent as never, createUserMessage)
  const scope = { workspace:'workspace', session:'s', deviceId:'d', requestId:'12345678' }
  const read = { ...scope, command:{ kind:'session.read' as const } }
  await assert.rejects(run({ ...read, workspace:'other' }))
  await assert.rejects(run({ ...read, session:'other' }))
  assert.deepEqual(await run(read), { status:'running', messages:[{ seq:2,role:'assistant',text:'public' }] })
  const send = { ...scope, command:{ kind:'chat.send' as const, text:'hello' } }
  await run(send)
  await run({ ...scope, command:{ kind:'session.stop' } })
  agent.status = 'idle'
  await run(send)
  assert.deepEqual(actions,['steer','stop','followup'])
})

test('voice frames fail closed when no speech recognizer was configured',async()=>{
  const agent={ id:'s',status:'idle',session:{ events:[],surface:{ nodes:[] } } }
  const run=sessionDispatch('workspace',()=>agent as never,createUserMessage)
  await assert.rejects(run({ workspace:'workspace',session:'s',deviceId:'d',requestId:'12345678',command:{
    kind:'voice.frame',stream:'voice001',sequence:0,pcm:Buffer.alloc(3200).toString('base64'),end:true } }))
})
