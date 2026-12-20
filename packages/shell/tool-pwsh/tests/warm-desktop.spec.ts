import { expect, it } from 'vitest'
import { warmDesktop, warmDesktopBatch } from '../src/warm-desktop.ts'

it.skipIf(process.platform !== 'win32')('isolates fields and never evaluates desktop input as a command', async () => {
  const script = "if ($env:PHX_ACTION -eq 'end') { throw 'stop' }; [string]$PID + ':' + $env:PHX_TEXT"
  const text = 'ñ $(throw "unsafe")'
  const first = await warmDesktop(script, 'test', { PHX_TEXT: text }, 5000)
  const second = await warmDesktop(script, 'test', {}, 5000)
  expect(first).toBe(second + text)
  await expect(warmDesktop(script, 'test', { PHX_ACTION: 'end' }, 5000)).rejects.toThrow('stop')
}, 12000)

it.skipIf(process.platform !== 'win32')('executes action batches sequentially on the same warm actuator', async () => {
  const script = "[string]$PID + ':' + $env:PHX_NO_ACTIVATE + ':' + $env:PHX_STEP"
  const results = await warmDesktopBatch(
    script,
    'batch-test',
    [{ PHX_STEP: '1' }, { PHX_STEP: '2' }],
    5000,
  )
  expect(results).toHaveLength(2)
  const [firstResult = '', secondResult = ''] = results
  const [pid1, act1, step1] = firstResult.split(':')
  const [pid2, act2, step2] = secondResult.split(':')
  expect(pid1).toBe(pid2)
  expect(act1).toBe('1')
  expect(act2).toBe('1')
  expect(step1).toBe('1')
  expect(step2).toBe('2')
}, 12000)
