import { mkdtemp,mkdir,writeFile,rm,rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { afterEach,describe,expect,it } from 'vitest'
import { JsonWakeStore,WakeEngine,WakeDeferredError,type WakeExecution } from '../src/wake-engine.ts'
import { authorizeLocalFileScope,sampleLocalFile } from '../src/local-file-wake-scope.ts'
import { LocalFileWakeLedger,LocalFileWakeFeed,armLocalFileWatch } from '../src/local-file-wake-feed.ts'
const roots:string[]=[]
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'phoenix-file-feed-qa-'));roots.push(root);await mkdir(join(root,'incoming'))
  return { root,path:join(root,'incoming','report.txt'),ledger:join(root,'ledger.json'),wake:join(root,'wake.json') }
}
afterEach(async()=>{for(const root of roots.splice(0))if(resolve(dirname(root))===resolve(tmpdir())&&root.includes('phoenix-file-feed-qa-'))await rm(root,{ recursive:true,force:true })})

describe('native local file wake durable feed',()=>{
  it('does not notify for a preexisting file; a future modification fires exactly once across a recreated engine and ledger',async()=>{
    const f=await fixture(),seen:WakeExecution[]=[];await writeFile(f.path,'old synthetic file')
    const open=()=>new WakeEngine(new JsonWakeStore(f.wake),{ execute:async (e)=>{seen.push(e);return { summary:'notified' }} })
    let engine=open();let ledger=new LocalFileWakeLedger(f.ledger);const scope=await authorizeLocalFileScope(f.root,'incoming/report.txt')
    const rule=await armLocalFileWatch(engine,ledger,scope,await sampleLocalFile(scope),'owner-chat','file.modified',false,'Report')
    await new LocalFileWakeFeed(engine,ledger).poll();expect(seen).toEqual([])
    await writeFile(f.path,'new fictional content with different length');await new LocalFileWakeFeed(engine,ledger).poll()
    expect(seen).toHaveLength(1);expect(seen[0]?.trigger.id).toBe(rule.id);expect(JSON.stringify(seen[0]?.event)).not.toContain('new fictional content')
    engine=open();ledger=new LocalFileWakeLedger(f.ledger);await new LocalFileWakeFeed(engine,ledger).poll()
    expect(seen).toHaveLength(1);expect((await engine.get(rule.id))?.fireCount).toBe(1)
  })
  it('preserves an event through foreground deferral and completes a once-only creation rule',async()=>{
    const f=await fixture(),seen:WakeExecution[]=[];let busy=true
    const engine=new WakeEngine(new JsonWakeStore(f.wake),{ execute:async (e)=>{if(busy)throw new WakeDeferredError('foreground');seen.push(e);return { summary:'notified' }} })
    const ledger=new LocalFileWakeLedger(f.ledger),scope=await authorizeLocalFileScope(f.root,'incoming/report.txt')
    const rule=await armLocalFileWatch(engine,ledger,scope,await sampleLocalFile(scope),'owner-chat','file.created',true,'Report')
    await writeFile(f.path,'fictional');await new LocalFileWakeFeed(engine,ledger).poll();expect(seen).toHaveLength(0)
    expect((await ledger.list())[0]?.pending).toBeDefined()
    busy=false;await new LocalFileWakeFeed(engine,new LocalFileWakeLedger(f.ledger)).poll()
    expect(seen).toHaveLength(1);expect((await engine.get(rule.id))?.status).toBe('completed')
    await new LocalFileWakeFeed(engine,ledger).poll();expect(seen).toHaveLength(1)
  })
  it('rebaselines after pause/resume and does not backfill changes during a pause',async()=>{
    const f=await fixture(),seen:WakeExecution[]=[]
    const engine=new WakeEngine(new JsonWakeStore(f.wake),{ execute:async (e)=>{seen.push(e);return {}} })
    await writeFile(f.path,'old');const ledger=new LocalFileWakeLedger(f.ledger),scope=await authorizeLocalFileScope(f.root,'incoming/report.txt')
    const rule=await armLocalFileWatch(engine,ledger,scope,await sampleLocalFile(scope),'owner-chat','file.modified',false,'Report')
    await engine.pause(rule.id);await new LocalFileWakeFeed(engine,ledger).poll();await writeFile(f.path,'changed while paused')
    await engine.resume(rule.id);await new LocalFileWakeFeed(engine,ledger).poll();expect(seen).toHaveLength(0)
    await writeFile(f.path,'another change after resume');await new LocalFileWakeFeed(engine,ledger).poll();expect(seen).toHaveLength(1)
  })
  it('does not report a disappeared parent as a file deletion and preserves the baseline',async()=>{
    const f=await fixture(),seen:WakeExecution[]=[]
    const engine=new WakeEngine(new JsonWakeStore(f.wake),{ execute:async (e)=>{seen.push(e);return {}} })
    const ledger=new LocalFileWakeLedger(f.ledger),scope=await authorizeLocalFileScope(f.root,'incoming/report.txt')
    await armLocalFileWatch(engine,ledger,scope,await sampleLocalFile(scope),'owner-chat','file.deleted',false,'Report')
    await rmdir(join(f.root,'incoming'));await new LocalFileWakeFeed(engine,ledger).poll();expect(seen).toHaveLength(0)
    expect((await ledger.list())[0]?.issue).toBe('scope-changed')
  })
  it('loads legacy unbound local-filesystem rules without blocking other persisted routines or firing them',async()=>{
    const f=await fixture(),seen:WakeExecution[]=[]
    const saved={ id:'legacy-file',title:'Legacy generic rule',source:'local-filesystem',eventType:'file.created',instruction:'Notify',
      mode:'notify',once:false,createdBy:'user',createdAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-01T00:00:00.000Z',
      matchers:[],targetAgentId:'owner-chat',status:'active',fireCount:0,history:[] }
    await writeFile(f.wake,JSON.stringify({ version:1,triggers:[saved] }))
    const engine=new WakeEngine(new JsonWakeStore(f.wake),{ execute:async (e)=>{seen.push(e);return {}} })
    expect(await engine.list()).toHaveLength(1)
    const event={ id:'event-legacy',source:'local-filesystem',eventType:'file.created',
      occurredAt:'2026-12-31T00:00:00.000Z',attributes:{ path:'incoming/report.txt' } }
    expect((await engine.emit(event)).fired).toBe(0);expect(seen).toEqual([])
    expect(await engine.cancel(saved.id)).toMatchObject({ status:'cancelled' })
    await expect(engine.create({ title:'New generic',source:'github',eventType:'workflow.completed',instruction:'Observe',
      createdBy:'user' })).resolves.toMatchObject({ status:'active' })
  })

})
