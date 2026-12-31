import { describe,expect,it,vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { mkdtemp,mkdir,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { JsonWakeStore,WakeEngine } from '../src/wake-engine.ts'
import { LocalFileWakeLedger } from '../src/local-file-wake-feed.ts'
import { createLocalFileWakeTools,installLocalFileWatchApproval } from '../src/local-file-wake-tools.ts'
import { createWakeTools } from '../src/wake-tools.ts'

async function setup(approval:'allowed-once'|'rejected'|undefined){
  const dir=await mkdtemp(join(tmpdir(),'phoenix-local-file-tool-qa-'));await mkdir(join(dir,'incoming'))
  const ctx=new Context();await ctx.plugin(SystemPrompt);await ctx.plugin(ToolRuntime)
  const ask=vi.fn(async(_args:{ reason:string;risk:string })=>approval)
  if(approval!==undefined)ctx.provide('approval',{ request:ask } as never)
  const engine=new WakeEngine(new JsonWakeStore(join(dir,'wake.json')),{ execute:async()=>({}) })
  const ledger=new LocalFileWakeLedger(join(dir,'baseline.json'));installLocalFileWatchApproval(ctx)
  for(const tool of [...createLocalFileWakeTools(engine,ledger),...createWakeTools(engine)])ctx.tools.register(tool)
  let seq=0;const call=(name:string,args:unknown,agentId='owner-chat')=>ctx.tools.execute({ name,arguments:args,callId:`qa-${++seq}` as never,
    signal:new AbortController().signal,agent:{ id:agentId,ctx,session:{ header:{ cwd:dir } } } as never })
  return { dir,engine,ledger,ask,call,cleanup:async()=>{
    await ctx.fiber.dispose()
    if(resolve(dirname(dir))===resolve(tmpdir()))await rm(dir,{ recursive:true,force:true })
  } }
}
const input={ relative_path:'incoming/report.txt',event_type:'file.created',once:true }

describe('exact local file owner approval and tool registry',()=>{
  it.each(['rejected',undefined] as const)('creates no scope for %s approval',async (approval)=>{
    const h=await setup(approval);try{expect((await h.call('phoenix_local_file_watch_create',input)).isError).toBe(true)
      expect(await h.engine.list()).toEqual([]);expect(await h.ledger.list()).toEqual([])}finally{await h.cleanup()}
  })
  it('asks for exact path, stores one future-only owner rule, denies cross-chat visibility and cancellation',async()=>{
    const h=await setup('allowed-once');try{
      expect((await h.call('phoenix_local_file_watch_create',input)).isError).toBe(false)
      expect(h.ask.mock.calls[0]?.[0].reason).toContain(h.dir);expect(h.ask.mock.calls[0]?.[0].reason).toContain(input.relative_path)
      expect((await h.call('phoenix_local_file_watch_create',input)).isError).toBe(false)
      const rules=await h.engine.list();expect(rules).toHaveLength(1)
      expect(rules[0]).toMatchObject({ source:'local-filesystem',mode:'notify',targetAgentId:'owner-chat',once:true })
      expect((await h.ledger.list())[0]?.baseline).toEqual({ state:'absent' })
      expect((await h.call('phoenix_local_file_watch_status',{},'other-chat')).value).toEqual([])
      expect((await h.call('phoenix_wake_trigger_list',{},'other-chat')).value).toEqual([])
      expect((await h.call('phoenix_wake_trigger_cancel',{ id:rules[0]?.id },'other-chat')).isError).toBe(true)
      expect((await h.call('phoenix_wake_trigger_cancel',{ id:rules[0]?.id })).isError).toBe(false)
    }finally{await h.cleanup()}
  })
  it('rejects a wildcard before creating an owner review or a rule',async()=>{
    const h=await setup('allowed-once');try{expect((await h.call('phoenix_local_file_watch_create',{ ...input,relative_path:'incoming/*.txt' })).isError).toBe(true)
      expect(h.ask).not.toHaveBeenCalled();expect(await h.engine.list()).toEqual([])}finally{await h.cleanup()}
  })
})
