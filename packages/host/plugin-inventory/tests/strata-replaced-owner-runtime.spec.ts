import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callStrataTool } from '../src/local-model/strata-library.ts'
import { listInstalledStrataModels, startInstalledStrata } from '../src/local-model/strata-runtime.ts'
import { recoverReplacedManagedStrata } from '../src/local-model/strata-duplicate-recovery.ts'

const state=vi.hoisted(()=>({ root:'', running:true }))
vi.mock('node:os', async importOriginal=>({ ...await importOriginal<typeof import('node:os')>(),freemem:()=>16e9 }))
vi.mock('../src/local-model/strata-manager.ts',()=>({
  discoverStrata:()=>({ installRoot:state.root,python:join(state.root,'python.exe') }),
  holdStrataLifecycle:()=>()=>{},waitForStrataMaintenance:async()=>{},ensureStrataControl:async()=>{},
}))
vi.mock('../src/local-model/strata-library.ts',()=>({ callStrataTool:vi.fn(),invalidateStrataLibrary:vi.fn() }))
vi.mock('../src/local-model/strata-duplicate-recovery.ts',()=>({
  assertNoUntrackedStrata:vi.fn(async()=>{}), recoverPreviousOwnedStrata:vi.fn(async()=>[]),
  rememberStrataOwnerReceipt:vi.fn(async()=>{}), recoverReplacedManagedStrata:vi.fn(async()=>false),
}))

async function fixture() {
  state.root=await mkdtemp(join(tmpdir(),'strata-replaced-runtime-'))
  state.running=true
  const id='phoenix-fixture'
  const folder=join(state.root,'.strata-mcp')
  await mkdir(folder)
  const native=join(state.root,'test.gguf')
  await writeFile(native,'fixture')
  await writeFile(join(state.root,'strata-'+id+'.json'),JSON.stringify({ model_name:id,arch:'test',exe:'component:strata',args:['--native',native] }))
  await writeFile(join(folder,'server.json'),JSON.stringify({ port:8123,pid:1234,ident:'win:2',model:id,config:'strata-'+id+'.json' }))
  const installed={ models:[{ model:id,model_name:id,config:'strata-'+id+'.json',ready:true,parts_missing:0,host:'127.0.0.1',api_key_set:false,context:8192,images:'on' }] }
  const live={ port:8123,model:id,busy:false,loaded:true,context:8192,images:true,api_key_required:false,activity:{ queued:0 },
    url:'http://127.0.0.1:8123',started_by:'this MCP server (pid 1234)' }
  vi.mocked(callStrataTool).mockImplementation(async (tool)=>{
    if(tool==='strata_models')return {}
    if(tool==='strata_start'){
      const server={ port:9999,pid:4567,ident:'win:3',model:id,config:'strata-'+id+'.json' }
      await writeFile(join(folder,'server.json'),JSON.stringify(server))
      return { server }
    }
    return { installed,running:state.running?[live]:[],loading:false,install:{ running:false } }
  })
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({ service:'strata',loaded:true,model:id,max_context:8192,images:true,api_key:false })))
  const model=(await listInstalledStrataModels(true))[0]!
  return { model,id }
}

afterEach(async()=>{
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  if(state.root)await rm(state.root,{ recursive:true,force:true })
})

describe('managed startup reconciliation',()=>{
  it('allows recovery of a replaced lease only when enabled, then starts the ordinary exact model once',async()=>{
    const { model,id }=await fixture()
    vi.mocked(recoverReplacedManagedStrata).mockImplementation(async()=>{state.running=false;return true})
    const started=await startInstalledStrata(model,9999,true)
    expect(started.baseUrl).toBe('http://127.0.0.1:9999/v1')
    expect(recoverReplacedManagedStrata).toHaveBeenCalledOnce()
    expect(vi.mocked(callStrataTool).mock.calls.filter(([name])=>name==='strata_start')).toEqual([
      ['strata_start',{ model:id,port:9999,wait_seconds:180 },200000],
    ])
  })
  it('does not invoke replaced-instance recovery without always-on permission',async()=>{
    const { model }=await fixture()
    await expect(startInstalledStrata(model,9999,false)).rejects.toThrow('Another Strata process')
    expect(recoverReplacedManagedStrata).not.toHaveBeenCalled()
    expect(vi.mocked(callStrataTool).mock.calls.some(([name])=>name==='strata_start')).toBe(false)
  })
  it('does not start a second model on an ambiguous handoff',async()=>{
    const { model }=await fixture()
    vi.mocked(recoverReplacedManagedStrata).mockResolvedValue(false)
    await expect(startInstalledStrata(model,9999,true)).rejects.toThrow('Another Strata process')
    expect(recoverReplacedManagedStrata).toHaveBeenCalledOnce()
    expect(vi.mocked(callStrataTool).mock.calls.some(([name])=>name==='strata_start')).toBe(false)
  })
})
