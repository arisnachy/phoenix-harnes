import { describe, it, expect, vi } from 'vitest'
import { runGpuTurn } from '../src/local-model/image-gpu-turn.js'

describe('FLUX GPU turn', () => {
  it('restores the same model after a render', async () => {
    const calls: string[] = []
    const hooks = { stop: async () => { calls.push('stop') }, resume: async () => { calls.push('resume') } }
    const r = await runGpuTurn(hooks, async () => { calls.push('render'); return 'png' }, new AbortController().signal)
    expect(r).toBe('png')
    expect(calls).toEqual(['stop', 'render', 'resume'])
  })
  it('restores after failure and does not render a cancelled job', async () => {
    const cancel = new AbortController()
    const hooks = { stop: async () =>{  cancel.abort() }, resume: vi.fn(async () => {}) }
    const render = vi.fn(async () => 'png')
    await expect(runGpuTurn(hooks, render, cancel.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(render).not.toHaveBeenCalled()
    expect(hooks.resume).toHaveBeenCalledOnce()
  })
})
