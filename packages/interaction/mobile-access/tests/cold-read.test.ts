import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as dispatch from '../src/session-dispatch.ts'

const input = { deviceId: 'phone', workspace: 'desktop', session: 'bound-session', requestId: 'request123', command: { kind: 'session.read' } } as const

void test('signed mobile read resumes only its existing cold session', async () => {
  let agent: ReturnType<Parameters<typeof dispatch.sessionDispatch>[1]>
  const expected = { id: input.session } as NonNullable<typeof agent>
  const resumed: string[] = []
  const resolve = (id: string) => id === input.session ? agent : undefined
  const resume = (id: string) => { resumed.push(id); agent = expected; return Promise.resolve() }
  assert.equal(await dispatch.recoverMobileReadAgent(input, resolve, resume, () => true), expected)
  assert.deepEqual(resumed, [input.session])
  assert.equal(await dispatch.recoverMobileReadAgent(input, resolve, resume, () => true), expected)
  assert.deepEqual(resumed, [input.session])
})

void test('cold recovery cannot resume an unauthorized read or an unrelated mutation', async () => {
  let attempts = 0
  const resume = () => { attempts++; return Promise.resolve() }
  await assert.rejects(dispatch.recoverMobileReadAgent(input, () => undefined, resume, () => false))
  assert.equal(await dispatch.recoverMobileReadAgent({ ...input, command: { kind: 'chat.send', text: 'test' } }, () => undefined, resume, () => true), undefined)
  assert.equal(attempts, 0)
})

void test('revocation during cold recovery prevents returning the reopened session', async () => {
  let allowed = true
  let agent: ReturnType<Parameters<typeof dispatch.sessionDispatch>[1]>
  await assert.rejects(dispatch.recoverMobileReadAgent(input, () => agent, () => {
    agent = { id: input.session } as NonNullable<typeof agent>; allowed = false; return Promise.resolve()
  }, () => allowed))
})
