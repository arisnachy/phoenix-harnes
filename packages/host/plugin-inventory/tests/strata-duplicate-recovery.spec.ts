import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { parseStrataOwnerReceipt, releaseOwnedStrataDuplicates } from '../src/local-model/strata-duplicate-recovery.ts'

const root = join(process.cwd(), 'strata-install', 'install')
const model = { id: 'strata:qwen', modelName: 'qwen', context: 131072, profileHash: 'same' }
const receipt = parseStrataOwnerReceipt(['strata:qwen', 131072, 51172, 321, 'win:1234567', 'same', true])!
const listener = { pid: 321, port: 51172, token: 'win:1234567', executable: join(root, '..', 'components', 'control', 'python.exe') }
const health = { service: 'strata', loaded: true, model: 'qwen', max_context: 131072, api_key: false }

function deps() {
  return {
    listeners: vi.fn(async () => [listener]),
    health: vi.fn(async () => health).mockResolvedValueOnce(health).mockResolvedValueOnce({ ...health, loaded: false }),
    status: vi.fn(async () => ({ busy: false, queued: 0 })),
    unload: vi.fn(async () => ({ status: 'unloaded' })),
  }
}

describe('Strata duplicate recovery', () => {
  it('unloads an older same-profile idle owner and confirms memory release', async () => {
    const io = deps()
    expect(await releaseOwnedStrataDuplicates([receipt], 60979, model, root, io)).toEqual([51172])
    expect(io.unload).toHaveBeenCalledExactlyOnceWith(51172)
  })

  it('never touches the retained current model', async () => {
    const io = deps()
    expect(await releaseOwnedStrataDuplicates([receipt], 51172, model, root, io)).toEqual([])
    expect(io.unload).not.toHaveBeenCalled()
  })

  it('does not trust recycled PIDs or mismatched listener ports', async () => {
    const io = deps()
    io.listeners.mockResolvedValue([{ ...listener, token: 'win:9999' }])
    expect(await releaseOwnedStrataDuplicates([receipt], 60979, model, root, io)).toEqual([])
    expect(io.unload).not.toHaveBeenCalled()
  })

  it('refuses a busy or queued duplicate instead of interrupting work', async () => {
    const io = deps()
    io.status.mockResolvedValue({ busy: false, queued: 1 })
    await expect(releaseOwnedStrataDuplicates([receipt], 60979, model, root, io)).rejects.toThrow('busy')
    expect(io.unload).not.toHaveBeenCalled()
  })

  it('refuses a changed profile and unverified unload', async () => {
    const io = deps()
    await expect(releaseOwnedStrataDuplicates([receipt], 60979, { ...model, profileHash: 'changed' }, root, io)).rejects.toThrow()
    expect(io.unload).not.toHaveBeenCalled()
    const io2 = deps()
    io2.unload.mockResolvedValue({ status: 'unknown' })
    await expect(releaseOwnedStrataDuplicates([receipt], 60979, model, root, io2)).rejects.toThrow('confirm')
  })

  it('rejects malformed or non-Windows receipts', () => {
    expect(parseStrataOwnerReceipt(['strata:qwen', 131072, 51172, 321, 'unknown', 'same', true])).toBeUndefined()
    expect(parseStrataOwnerReceipt(['strata:qwen', 131072, 70000, 321, 'win:123', 'same', true])).toBeUndefined()
  })
})
