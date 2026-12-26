import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localH3RequestHasTerminalQa } from '../src/local-h3-qa-terminal.ts'

const user = { type:'user/message', data:{ source:{ kind:'user' } } }
const injected = { type:'user/message', data:{ source:{ kind:'plugin' } } }
const call = (callId:string,name='local_video_generation') => ({ type:'tool/call',data:{ callId,name } })
const result = (callId:string,code='PHOENIX_H3_QA_TERMINAL') => ({ type:'tool/result',data:{
  message:{ source:{ kind:'tool',callId } },error:{ code },
} })

test('blocks revised plans after terminal QA in the same human request, including injected context', () => {
  const history=[user,call('a'),call('b'),result('a'),injected]
  assert.equal(localH3RequestHasTerminalQa(history,'b'),true)
  assert.equal(localH3RequestHasTerminalQa(structuredClone(history),'b'),true)
})

test('new human request and preflight failure are not blocked; only matching video call evidence counts', () => {
  const history=[user,call('a'),result('a'),user,call('b'),result('b','INVALID_ARGS'),call('c')]
  assert.equal(localH3RequestHasTerminalQa(history,'c'),false)
  assert.equal(localH3RequestHasTerminalQa([user,call('a','web_search'),result('a'),call('b')],'b'),false)
  assert.equal(localH3RequestHasTerminalQa([user,result('a'),call('b')],'b'),false)
  assert.equal(localH3RequestHasTerminalQa([user,call('a'),result('a'),call('b')],'foreign'),false)
})
