import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { parseStrataOwnerReceipt, readStrataOwnerReceipts, releaseOwnedStrataDuplicates, rememberStrataOwnerReceipt, strataRecoveryUrl } from '../src/local-model/strata-duplicate-recovery.ts'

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

it('reads bounded ownership receipts and prefers the current matching port', async () => {
  const storage = await mkdtemp(join(tmpdir(), 'phoenix-strata-owner-test-'))
  try {
    expect(await readStrataOwnerReceipts(storage)).toEqual([])
    await rememberStrataOwnerReceipt(storage, JSON.stringify(null))
    await rememberStrataOwnerReceipt(storage, JSON.stringify(receipt))
    const current = ['strata:qwen', 131072, 51172, 987, 'win:9', 'same', true]
    const control = join(storage, '.strata-mcp')
    await writeFile(join(control, 'phoenix-owner.json'), JSON.stringify(current))
    const ledger = join(control, 'phoenix-owned-servers')
    await writeFile(join(ledger, '2234.json'), '{')
    await writeFile(join(ledger, '2235.json'), JSON.stringify(receipt))
    await mkdir(join(ledger, '2236.json'))
    expect(await readStrataOwnerReceipts(storage)).toEqual([current])
  } finally { await rm(storage, { recursive: true, force: true }) }
})

it('does not unload when the service identity, key policy, or memory release is unverified', async () => {
  const wrong = deps()
  wrong.health.mockReset().mockResolvedValue({ ...health, service: 'different' })
  await expect(releaseOwnedStrataDuplicates([receipt], undefined, model, root, wrong)).rejects.toThrow('verified')
  expect(wrong.unload).not.toHaveBeenCalled()

  const keyed = deps()
  keyed.health.mockReset().mockResolvedValue({ ...health, api_key: true })
  await expect(releaseOwnedStrataDuplicates([receipt], undefined, model, root, keyed)).rejects.toThrow('verified')
  expect(keyed.unload).not.toHaveBeenCalled()

  const idle = deps()
  idle.health.mockReset().mockResolvedValue({ ...health, loaded: false })
  expect(await releaseOwnedStrataDuplicates([receipt], undefined, model, root, idle)).toEqual([])
  expect(idle.unload).not.toHaveBeenCalled()

  const resident = deps()
  resident.health.mockReset().mockResolvedValue(health)
  await expect(releaseOwnedStrataDuplicates([receipt], undefined, model, root, resident)).rejects.toThrow('resident')
})

it('preserves the loopback guard and supports legacy receipts without a profile hash', async () => {
  expect(() => strataRecoveryUrl(0, '/health')).toThrow('Invalid Strata loopback port')
  expect(() => strataRecoveryUrl(65536, '/health')).toThrow('Invalid Strata loopback port')
  expect(strataRecoveryUrl(51172, '/health')).toBe('http://127.0.0.1:51172/health')
  const old = parseStrataOwnerReceipt([model.id, model.context, 51172, 321, 'win:1234567', null, false])
  if (!old) throw Error('Legacy owner receipt should parse')
  const legacy = { id: model.id, modelName: model.modelName, context: model.context }
  expect(await releaseOwnedStrataDuplicates([old], undefined, legacy, root, deps())).toEqual([51172])
})
