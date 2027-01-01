import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach,describe,expect,it,vi } from 'vitest'
import { assertNoUntrackedStrata, recoverReplacedManagedStrata, windowsStrataListeners } from '../src/local-model/strata-duplicate-recovery.ts'

const inventory=vi.hoisted(()=>({ listener: {} as object, rows: undefined as unknown[] | undefined, retired: true }))
vi.mock('node:child_process', async (importOriginal)=>{
  const actual=await importOriginal<typeof import('node:child_process')>()
  const { promisify }=await import('node:util')
  const execFile=vi.fn()
  Object.defineProperty(execFile,promisify.custom,{ value:async (_exe: string,args: string[])=>{
    const script=args.at(-1)??''
    if(script.includes('PHOENIX_STRATA_OWNER_PIDS'))return { stdout:JSON.stringify(inventory.rows ?? [inventory.listener]),stderr:'' }
    if(script.includes('Get-NetTCPConnection'))return { stdout:JSON.stringify({ pids:inventory.retired?[2288]:[2288,29056],ports:[49377] }),stderr:'' }
    throw new Error('Unexpected process inventory')
  } })
  return { ...actual,execFile }
})

const platform=Object.getOwnPropertyDescriptor(process,'platform')!
const model={ id:'strata:phoenix-fixture',modelName:'phoenix-fixture',context:262144,profileHash:'b'.repeat(64),vision:true }
const port=49377
const current={ port,pid:2288,ident:'win:222',model:model.modelName,config:'strata-'+model.modelName+'.json' }
const row={ model:model.modelName,port,url:'http://127.0.0.1:'+String(port),context:model.context,images:true,loaded:true,
  busy:false,activity:{ queued:0 },api_key_required:false,started_by:'this MCP server (pid 2288)' }
const health={ service:'strata',model:model.modelName,max_context:model.context,images:true,loaded:true,api_key:false }
let temp=''
type ControllerStatus = { running: object[]; loading: boolean; install: { running: boolean } }

async function fixture() {
  Object.defineProperty(process,'platform',{ ...platform,value:'win32' })
  temp=await mkdtemp(join(tmpdir(),'phoenix-replacement-windows-'))
  const root=join(temp,'install')
  const dir=join(root,'.strata-mcp')
  await mkdir(dir,{ recursive:true })
  const python=join(temp,'components','control','0.1.94','python','python.exe')
  inventory.listener={ pid:current.pid,port,token:current.ident,executable:python }
  inventory.retired=true
  inventory.rows=undefined
  await writeFile(join(dir,'server.json'),JSON.stringify(current))
  await writeFile(join(dir,'phoenix-owner.json'),JSON.stringify([model.id,model.context,port,29056,'win:111','a'.repeat(64),true]))
  vi.stubGlobal('fetch',vi.fn(async (url:string)=>Response.json(url.endsWith('/health')?health:{ busy:false,queued:0 })))
  const official=vi.fn(async ():Promise<ControllerStatus>=>({ running:[row],loading:false,install:{ running:false } }))
  official.mockResolvedValueOnce({ running:[row],loading:false,install:{ running:false } })
    .mockResolvedValueOnce({ running:[row],loading:false,install:{ running:false } })
    .mockResolvedValueOnce({ running:[],loading:false,install:{ running:false } })
  const stop=vi.fn(async()=>({ model:model.modelName,port,engine_unloaded:'unloaded',ended_cleanly:true }))
  return { root,dir,python,official,stop }
}
afterEach(async()=>{
  Object.defineProperty(process,'platform',platform)
  vi.unstubAllGlobals()
  if(temp)await rm(temp,{ recursive:true,force:true })
  temp=''
})

describe('Windows replaced-lease adapter',()=>{
  it('routes decoded PowerShell listener rows through the strict shape boundary', async () => {
    const f = await fixture()
    inventory.rows = [null, 5, { ...inventory.listener, pid: '2288' }, { ...inventory.listener, extra: 'ignore' }]
    expect(await windowsStrataListeners([current.pid])).toEqual([
      { pid: current.pid, port, token: current.ident, executable: f.python },
    ])
  })

  it('rejects malformed registration before liveness check and never unloads an untracked resident', async () => {
    const f = await fixture()
    const registrations = join(temp, 'procs')
    await mkdir(registrations)
    await writeFile(join(registrations, '2345.json'), JSON.stringify({ role: 'engine', pid: 2345, parent: { pid: current.pid, token: 'w:222' } }))
    await writeFile(join(registrations, '2346.json'), JSON.stringify({ role: 'engine', pid: 2346, parent: { pid: current.pid, token: 'w:bad' } }))
    const presence = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal !== 0) throw Error('Unexpected process action')
      return true
    })
    try {
      await expect(assertNoUntrackedStrata(f.root, [])).rejects.toThrow('Another registered Strata instance')
      expect(presence).toHaveBeenCalledExactlyOnceWith(2345, 0)
      await expect(assertNoUntrackedStrata(f.root, [port])).resolves.toBeUndefined()
      expect(f.stop).not.toHaveBeenCalled()
    } finally { presence.mockRestore() }
  })

  it('reads bounded real local state and accepts only matching official OS inventory, health and status',async()=>{
    const f=await fixture()
    expect(await recoverReplacedManagedStrata(f.root,f.python,model,f.official,f.stop)).toBe(true)
    expect(f.stop).toHaveBeenCalledExactlyOnceWith(port)
  })
  it('never auto-stops a recent historical ledger port without the current owner',async()=>{
    const f=await fixture()
    const ledger=join(f.dir,'phoenix-owned-servers')
    await mkdir(ledger)
    await writeFile(join(ledger,String(port)+'.json'),JSON.stringify([model.id,model.context,port,29056,'win:111','a'.repeat(64),true]))
    await writeFile(join(f.dir,'phoenix-owner.json'),JSON.stringify([model.id,model.context,50001,29056,'win:111','a'.repeat(64),true]))
    expect(await recoverReplacedManagedStrata(f.root,f.python,model,f.official,f.stop)).toBe(false)
    expect(f.stop).not.toHaveBeenCalled()
  })
  it('refuses when old PID remains live or the controller record is too large',async()=>{
    const f=await fixture()
    inventory.retired=false
    expect(await recoverReplacedManagedStrata(f.root,f.python,model,f.official,f.stop)).toBe(false)
    inventory.retired=true
    await writeFile(join(f.dir,'server.json'),' '.repeat(5000))
    expect(await recoverReplacedManagedStrata(f.root,f.python,model,f.official,f.stop)).toBe(false)
    expect(f.stop).not.toHaveBeenCalled()
  })
  it('refuses external interpreter paths and non-Windows without official calls',async()=>{
    const f=await fixture()
    expect(await recoverReplacedManagedStrata(f.root,join(temp,'untrusted','python.exe'),model,f.official,f.stop)).toBe(false)
    Object.defineProperty(process,'platform',{ ...platform,value:'linux' })
    expect(await recoverReplacedManagedStrata(f.root,f.python,model,f.official,f.stop)).toBe(false)
    expect(f.official).not.toHaveBeenCalled()
    expect(f.stop).not.toHaveBeenCalled()
  })
})

it('refuses a malformed current receipt even with a verified tracked server',async()=>{
  const f=await fixture()
  await writeFile(join(f.dir,'phoenix-owner.json'),'invalid receipt')
  expect(await recoverReplacedManagedStrata(f.root,f.python,model,f.official,f.stop)).toBe(false)
  expect(f.official).not.toHaveBeenCalled()
  expect(f.stop).not.toHaveBeenCalled()
})
