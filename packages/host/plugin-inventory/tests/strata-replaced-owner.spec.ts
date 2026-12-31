import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { parseStrataOwnerReceipt, recoverReplacedStrataLease } from '../src/local-model/strata-duplicate-recovery.ts'

const model = { id: 'strata:phoenix-local-test', modelName: 'phoenix-local-test', context: 262144, profileHash: 'b'.repeat(64), vision: true }
const port = 49377
const python = join(process.cwd(), 'Strata', 'components', 'control', '0.1.94', 'python', 'python.exe')
const old = parseStrataOwnerReceipt([model.id, model.context, port, 29056, 'win:111', 'a'.repeat(64), true])!
const current = { port, pid: 2288, ident: 'win:222', model: model.modelName, config: 'strata-' + model.modelName + '.json' }
const row = { model: model.modelName, port, url: 'http://127.0.0.1:' + String(port), context: model.context, images: true, loaded: true,
  busy: false, activity: { queued: 0 }, api_key_required: false, started_by: 'this MCP server (pid 2288)' }
const health = { service: 'strata', model: model.modelName, max_context: model.context, images: true, loaded: true, api_key: false }

type ControllerStatus = { running: unknown[]; loading: boolean; install: { running: boolean } }

function io() {
  return {
    receipts: vi.fn(async () => [old]),
    tracked: vi.fn(async () => current),
    previousExited: vi.fn(async () => true),
    listeners: vi.fn(async () => [{ pid: current.pid, port, token: current.ident, executable: python }]),
    health: vi.fn(async () => health),
    status: vi.fn(async () => ({ busy:false, queued:0 })),
    officialStatus: vi.fn(async (): Promise<ControllerStatus> => ({ running:[row], loading:false, install:{ running:false } })),
    stop: vi.fn(async () => ({ model:model.modelName, port, engine_unloaded:'unloaded', ended_cleanly:true })),
  }
}

describe('Strata recovery of a replaced managed lease on the same reserved port', () => {
  it('recovers only after the original owner exited and official variant, PID, listener and idle status agree', async () => {
    const deps=io()
    deps.officialStatus.mockResolvedValueOnce({ running:[row], loading:false, install:{ running:false } })
      .mockResolvedValueOnce({ running:[row], loading:false, install:{ running:false } })
      .mockResolvedValueOnce({ running:[], loading:false, install:{ running:false } })
    expect(await recoverReplacedStrataLease(model, python, deps)).toBe(true)
    expect(deps.stop).toHaveBeenCalledExactlyOnceWith(port)
  })
  it('refuses to stop if the old owner has not positively exited', async () => {
    const deps=io()
    deps.previousExited.mockResolvedValue(false)
    expect(await recoverReplacedStrataLease(model, python, deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it('refuses a foreign port without a prior PHOENIX ownership receipt', async () => {
    const deps=io()
    deps.receipts.mockResolvedValue([])
    expect(await recoverReplacedStrataLease(model, python, deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it.each([
    { busy:true }, { activity:{ queued:1 } }, { activity:{} }, { model:'different' }, { context:131072 },
    { api_key_required:true }, { started_by:'external' }, { images:false },
  ])('refuses a foreign, busy, queued, or ambiguous controller: %j', async (patch) => {
    const deps=io()
    deps.officialStatus.mockResolvedValue({ running:[{ ...row,...patch }],loading:false,install:{ running:false } })
    expect(await recoverReplacedStrataLease(model, python, deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it('rejects a reused PID/creation token or an executable outside the active control', async () => {
    for(const patch of [{ token:'win:other' }, { executable:join(process.cwd(),'unknown.exe') }]) {
      const deps=io()
      deps.listeners.mockResolvedValue([{ pid:current.pid,port,token:current.ident,executable:python,...patch }])
      expect(await recoverReplacedStrataLease(model, python, deps)).toBe(false)
      expect(deps.stop).not.toHaveBeenCalled()
    }
  })
  it('rechecks the tracked identity and active/queued status before the single stop', async () => {
    const deps=io()
    deps.tracked.mockResolvedValueOnce(current).mockResolvedValueOnce({ ...current,pid:5000,ident:'win:333' })
    expect(await recoverReplacedStrataLease(model, python, deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it('does not authorize new startup if the official stop did not end that exact server', async () => {
    const deps=io()
    deps.stop.mockResolvedValue({ ...await deps.stop(),ended_cleanly:false })
    deps.stop.mockClear()
    expect(await recoverReplacedStrataLease(model, python, deps)).toBe(false)
    expect(deps.stop).toHaveBeenCalledExactlyOnceWith(port)
  })
  it('refuses when native health does not match the exact selected profile', async () => {
    const deps=io()
    deps.health.mockResolvedValue({ ...health, model:'another' })
    expect(await recoverReplacedStrataLease(model, python, deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
})

describe('fail-closed replacement admission', () => {
  const incompleteProfiles: Parameters<typeof recoverReplacedStrataLease>[0][] = [
    { id:model.id,modelName:model.modelName,context:model.context,vision:true },
    { ...model,profileHash:'unverified' },
    { id:model.id,modelName:model.modelName,context:model.context,profileHash:model.profileHash },
    { ...model,id:'not-a-strata-id' },
  ]
  it.each(incompleteProfiles)('requires a qualified selected profile: %j', async (incomplete)=>{
    const deps=io()
    expect(await recoverReplacedStrataLease(incomplete,python,deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it.each([
    { pid:0 }, { port:70000 }, { ident:'unknown' }, { model:'other' }, { config:'other.json' },
  ])('rejects malformed or different tracked identity: %j', async (patch)=>{
    const deps=io()
    deps.tracked.mockResolvedValue({ ...current,...patch })
    expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it.each([
    { service:'foreign' }, { loaded:false }, { max_context:8192 }, { images:false }, { api_key:true },
  ])('rejects incompatible native health: %j', async (patch)=>{
    const deps=io()
    deps.health.mockResolvedValue({ ...health,...patch })
    expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it.each([{ busy:true,queued:0 },{ busy:false,queued:1 }])('does not unload native work: %j',async (value)=>{
    const deps=io()
    deps.status.mockResolvedValue(value)
    expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it('refuses simultaneous loading, installation, or multiple controllers',async()=>{
    for (const value of [
      { running:[row],loading:true,install:{ running:false } },
      { running:[row],loading:false,install:{ running:true } },
      { running:[row,row],loading:false,install:{ running:false } },
    ]){
      const deps=io()
      deps.officialStatus.mockResolvedValue(value)
      expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
      expect(deps.stop).not.toHaveBeenCalled()
    }
  })
  it('does not stop after the controller changes between the final checks',async()=>{
    const deps=io()
    deps.tracked.mockResolvedValueOnce(current).mockResolvedValueOnce(current)
      .mockResolvedValueOnce({ ...current,pid:9999,ident:'win:44' })
    expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it('does not admit a second model on ambiguous stop or remaining tracked work',async()=>{
    const deps=io()
    expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
    expect(deps.stop).toHaveBeenCalledOnce()
    const failure=io()
    failure.stop.mockRejectedValue(new Error('uncertain outcome'))
    expect(await recoverReplacedStrataLease(model,python,failure)).toBe(false)
    expect(failure.stop).toHaveBeenCalledOnce()
  })
  it('does not stop when a process status read is unavailable',async()=>{
    const deps=io()
    deps.listeners.mockRejectedValue(new Error('process inventory unavailable'))
    expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  it('supports a verified profile whose reported model name differs from its installed ID',async()=>{
    const deps=io()
    const alias={ ...model,modelName:'local-alias' }
    deps.health.mockResolvedValue({ ...health,model:alias.modelName })
    deps.officialStatus.mockResolvedValueOnce({ running:[row],loading:false,install:{ running:false } })
      .mockResolvedValueOnce({ running:[row],loading:false,install:{ running:false } })
      .mockResolvedValueOnce({ running:[],loading:false,install:{ running:false } })
    expect(await recoverReplacedStrataLease(alias,python,deps)).toBe(true)
    expect(deps.stop).toHaveBeenCalledOnce()
  })
})

it('refuses a non-object running row from the official controller', async () => {
  const deps=io()
  deps.officialStatus.mockResolvedValue({ running:[null],loading:false,install:{ running:false } })
  expect(await recoverReplacedStrataLease(model,python,deps)).toBe(false)
  expect(deps.stop).not.toHaveBeenCalled()
})
