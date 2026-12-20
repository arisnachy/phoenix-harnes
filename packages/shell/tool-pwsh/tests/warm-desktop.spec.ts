import { expect, it } from 'vitest'
import { warmDesktop } from '../src/warm-desktop.ts'

it.skipIf(process.platform !== 'win32')('isolates fields and never evaluates desktop input as a command', async () => {
  const script = "if ($env:PHX_ACTION -eq 'end') { throw 'stop' }; [string]$PID + ':' + $env:PHX_TEXT"
  const text = 'ñ $(throw "unsafe")'
  const first = await warmDesktop(script, 'test', { PHX_TEXT: text }, 5000)
  const second = await warmDesktop(script, 'test', {}, 5000)
  expect(first).toBe(second + text)
  await expect(warmDesktop(script, 'test', { PHX_ACTION: 'end' }, 5000)).rejects.toThrow('stop')
}, 12000)
