import { describe,expect,it,vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime from '@phoenix-ai/dsh-llm'
import SessionStore,{ SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import { mkdtemp,mkdir,rm,writeFile,unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { JsonWakeStore,WakeEngine } from '@phoenix-ai/dsh-hardness-adapters/src/wake-engine.ts'
import { createWakeExecutor } from '@phoenix-ai/dsh-hardness-adapters/src/wake-runtime.ts'
import { LocalFileWakeLedger,LocalFileWakeFeed } from '@phoenix-ai/dsh-hardness-adapters/src/local-file-wake-feed.ts'
import { createLocalFileWakeTools,installLocalFileWatchApproval } from '@phoenix-ai/dsh-hardness-adapters/src/local-file-wake-tools.ts'

describe('PHOENIX native file notices through the real Host agent and tool registry',()=>{
  it.each(['created','modified','deleted'] as const)('delivers a future %s once to the approved chat even after ledger recreation',async (kind)=>{
    const root=await mkdtemp(join(tmpdir(),'phoenix-file-real-host-qa-')),ctx=new Context()
    try{
      await mkdir(join(root,'incoming'));const relative='incoming/report.txt',file=join(root,relative)
      if(kind!=='created')await writeFile(file,'synthetic initial content')
      await ctx.plugin(LlmRuntime);await ctx.plugin(SessionStore);await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime);await ctx.plugin(AgentRegistry);await ctx.plugin(AgentLoop,{ agents:[] })
      // No LLM adapter is registered: a native receipt cannot depend on inference.
      const ask=vi.fn(async()=>'allowed-once')
      ctx.provide('approval',{ request:ask } as never)
      const owner=ctx.agentLoop.create(SessionId('qa-file-owner'),{ provider:'unavailable-qa',model:'unavailable-qa' },{ cwd:root })
      const other=ctx.agentLoop.create(SessionId('qa-unrelated'),{ provider:'unavailable-qa',model:'unavailable-qa' },{ cwd:root })
      const open=()=>new WakeEngine(new JsonWakeStore(join(root,'rules.json')),createWakeExecutor(ctx.agents))
      let engine=open(),ledger=new LocalFileWakeLedger(join(root,'baseline.json'))
      installLocalFileWatchApproval(ctx)
      for(const tool of createLocalFileWakeTools(engine,ledger))ctx.tools.register(tool)
      const result=await ctx.tools.execute({ name:'phoenix_local_file_watch_create',
        arguments:{ relative_path:relative,event_type:'file.'+kind,once:true },callId:'qa-arm' as never,
        signal:new AbortController().signal,agent:owner })
      expect(result.isError).toBe(false);expect(ask).toHaveBeenCalledOnce()
      const [rule]=await engine.list();expect(rule?.targetAgentId).toBe(owner.id)
      await new LocalFileWakeFeed(engine,ledger).poll()
      expect(owner.session.events.filter(event=>event.type==='assistant/message')).toHaveLength(0)
      engine=open();ledger=new LocalFileWakeLedger(join(root,'baseline.json'))
      if(kind==='deleted')await unlink(file)
      else await writeFile(file,'synthetic new content with different length')
      const feed=new LocalFileWakeFeed(engine,ledger);await feed.poll();await feed.poll();await feed.stop()
      const visible=owner.session.events.filter(event=>event.type==='assistant/message')
      expect(visible).toHaveLength(1)
      expect(visible[0]?.data.message.source).toEqual({ kind:'model',provider:'phoenix-host',model:'local-file-wake' })
      const content=visible[0]?.data.message.content
      expect(JSON.stringify(content)).toContain(relative)
      expect(JSON.stringify(content)).not.toContain('synthetic new content')
      expect(other.session.events.filter(event=>event.type==='assistant/message')).toHaveLength(0)
      expect(await engine.get(rule!.id)).toMatchObject({ status:'completed',fireCount:1 })
      expect(owner.session.events.some(event=>event.type==='tool/call')).toBe(false)
    }finally{
      await ctx.fiber.dispose()
      if(resolve(dirname(root))===resolve(tmpdir())&&root.includes('phoenix-file-real-host-qa-'))await rm(root,{ recursive:true,force:true })
    }
  })
})
