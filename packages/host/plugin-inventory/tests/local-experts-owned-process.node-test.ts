import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { withOwnedExpertProcess } from '../src/local-experts/owned-process.ts'

const idleArgs = ['-e','setInterval(()=>{},1000)']
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

test('owned child stays alive during the operation and closes before success', async () => {
  let pid = 0
  const result = await withOwnedExpertProcess(process.execPath,idleArgs,{},AbortSignal.timeout(2000),1000,async (child) => {
    pid = child.pid
    assert.ok(alive(pid))
    return 'verified'
  })
  assert.equal(result,'verified')
  assert.equal(alive(pid),false)
})

test('owned child closes before failure or cancellation escapes', async () => {
  let pid = 0
  await assert.rejects(withOwnedExpertProcess(process.execPath,idleArgs,{},AbortSignal.timeout(2000),1000,async (child) => {
    pid = child.pid
    throw Error('fixture-operation-error')
  }), /fixture-operation-error/)
  assert.equal(alive(pid),false)
  const controller = new AbortController()
  await assert.rejects(withOwnedExpertProcess(process.execPath,idleArgs,{},controller.signal,1000,async (child, signal) => {
    pid=child.pid
    controller.abort()
    await sleep(500,undefined,{ signal })
  }), { name:'AbortError' })
  assert.equal(alive(pid),false)
})

test('timeout and unexpected exit abort work and never publish', async () => {
  let pid = 0
  await assert.rejects(withOwnedExpertProcess(process.execPath,idleArgs,{},new AbortController().signal,50,async (child,signal) => {
    pid=child.pid
    await sleep(500,undefined,{ signal })
    return 'late-result'
  }), /expert-process-timeout/)
  assert.equal(alive(pid),false)
  await assert.rejects(withOwnedExpertProcess(process.execPath,['-e','process.exit(2)'],{},new AbortController().signal,1000,async (_child,signal) => {
    await sleep(500,undefined,{ signal })
    return 'must-not-return'
  }), /expert-process-exited/)
})


test('one-shot expert command waits for normal close and rejects nonzero exit',async ()=>{
  const { runOwnedExpertCommand }=await import('../src/local-experts/owned-process.ts')
  await runOwnedExpertCommand(process.execPath,['-e','process.exit(0)'],{},new AbortController().signal,1000)
  await assert.rejects(runOwnedExpertCommand(process.execPath,['-e','process.exit(2)'],{},new AbortController().signal,1000),/expert-process-failed/)
  await assert.rejects(runOwnedExpertCommand(process.execPath,idleArgs,{},new AbortController().signal,50),/expert-process-timeout/)
})
