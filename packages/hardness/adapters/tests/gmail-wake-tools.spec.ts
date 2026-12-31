import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonWakeStore, WakeEngine } from '../src/wake-engine.ts'
import { GmailWakeLedger, gmailAccountHash } from '../src/gmail-wake-feed.ts'
import { createGmailWakeTools, installGmailWatchApproval, gmailWakeToolGuard } from '../src/gmail-wake-tools.ts'
import { createWakeTools } from '../src/wake-tools.ts'

async function setup(approval:'allowed-once'|'rejected'|undefined){
  const dir=await mkdtemp(join(tmpdir(),'phoenix-gmail-watch-tool-'))
  const ctx=new Context();await ctx.plugin(SystemPrompt);await ctx.plugin(ToolRuntime)
  const ask=vi.fn(async (_args:{ reason:string;risk:string })=>approval)
  if(approval!==undefined)ctx.provide('approval',{ request:ask } as never)
  const store=new JsonWakeStore(join(dir,'wake.json'))
  const engine=new WakeEngine(store,{ execute:async()=>({}) })
  const ledger=new GmailWakeLedger(join(dir,'cursor.json'))
  installGmailWatchApproval(ctx)
  for(const tool of [...createGmailWakeTools(engine,ledger),...createWakeTools(engine)])ctx.tools.register(tool)
  let sequence=0
  const call=(name:string,args:unknown,agentId='current-chat')=>ctx.tools.execute({ name,arguments:args,callId:`watch-${++sequence}` as never,
    signal:new AbortController().signal,agent:{ id:agentId,ctx,session:{ header:{} } } as never })
  return { ctx,engine,store,ask,call,cleanup:async()=>{await ctx.fiber.dispose();await rm(dir,{ recursive:true,force:true })} }
}
const input={ account_email:'owner@example.com',sender_email:'sender@example.com',subject_contains:'Invoice',draft_reply:true }

describe('Gmail wake tool with real scoped registry and owner review',()=>{
  it.each(['rejected',undefined] as const)('creates no Gmail watch when the owner review is %s',async (approval)=>{
    const h=await setup(approval)
    try{expect((await h.call('phoenix_gmail_watch_create',input)).isError).toBe(true);expect(await h.engine.list()).toEqual([])}
    finally{await h.cleanup()}
  })
  it('asks for exact scope, persists one notification-only account-bound rule, and refuses cross-chat management',async()=>{
    const h=await setup('allowed-once')
    try{
      expect((await h.call('phoenix_gmail_watch_create',input)).isError).toBe(false)
      expect(h.ask.mock.calls[0]?.[0].reason).toContain(input.account_email)
      expect(h.ask.mock.calls[0]?.[0].reason).toContain(input.sender_email)
      expect(h.ask.mock.calls[0]?.[0].reason).toContain(input.subject_contains)
      expect((await h.call('phoenix_gmail_watch_create',input)).isError).toBe(false)
      const rules=await new WakeEngine(h.store,{ execute:async()=>({}) }).list()
      expect(rules).toHaveLength(1);expect(rules[0]).toMatchObject({ source:'gmail',eventType:'email.received',mode:'notify',
        createdBy:'user',targetAgentId:'current-chat',gmailAccountHash:gmailAccountHash(input.account_email),gmailDraft:true })
      expect(rules[0]?.instruction).toContain('Never send')
      expect((await h.call('phoenix_gmail_watch_status',{},'other-chat')).value).toEqual([])
      expect((await h.call('phoenix_wake_trigger_cancel',{ id:rules[0]?.id },'other-chat')).isError).toBe(true)
      expect((await h.call('phoenix_wake_trigger_list',{},'other-chat')).value).toEqual([])
      expect((await h.call('phoenix_wake_trigger_cancel',{ id:rules[0]?.id })).isError).toBe(false)
    }finally{await h.cleanup()}
  })
})
it('allows only the exact approved account and message during a background draft, not send or PC actions',()=>{
  const call=(name:string,args:unknown,draft:boolean,human=false)=>{
    const events=[{ type:'turn/start',data:{} },{ type:'user/message',data:{ source:{ kind:'plugin',plugin:'hardness-gmail-wake' },content:[{
      type:'text',text:'Gmail authorized read: '+JSON.stringify({ message_id:'id1',account_email:'owner@example.com',draft }),
    }] } }]
    if(human)events.push({ type:'user/message',data:{ source:{ kind:'user' },content:[] } } as never)
    return gmailWakeToolGuard({ name,arguments:args,agent:{ session:{ events } } } as never)
  }
  expect(call('gmail_read',{ message_id:'id1',account_email:'owner@example.com' },true)).toBeUndefined()
  expect(call('gmail_read',{ message_id:'id2',account_email:'owner@example.com' },true)).toBeDefined()
  expect(call('gmail_read',{ message_id:'id1',account_email:'other@example.com' },true)).toBeDefined()
  expect(call('gmail_read',{ message_id:'id1',account_email:'owner@example.com',format:'raw' },true)).toBeDefined()
  expect(call('gmail_read',{ message_id:'id1',account_email:'owner@example.com' },false)).toBeDefined()
  expect(call('gmail_send',{},true)).toBeDefined()
  expect(call('write',{},true)).toBeDefined()
  expect(call('tool_search',{},true)).toBeUndefined()
  expect(call('write',{},true,true)).toBeUndefined()
})
it('enforces the background read boundary through the real ToolRuntime dispatch, not just the prompt',async()=>{
  const ctx=new Context();await ctx.plugin(SystemPrompt);await ctx.plugin(ToolRuntime)
  try{
    const dispatched:string[]=[]
    ctx.tools.guard(gmailWakeToolGuard)
    for(const name of ['gmail_read','gmail_send','write'])ctx.tools.register({ name,description:'synthetic tool',
      parameters:{ type:'object',additionalProperties:true },execute:async()=>{dispatched.push(name);return { ok:true }},
      output:{ schema:{ type:'object',additionalProperties:true },render:()=>[{ type:'text',text:'synthetic' }] },
    })
    const events=[{ type:'turn/start',data:{} },{ type:'user/message',data:{ source:{ kind:'plugin',plugin:'hardness-gmail-wake' },content:[{
      type:'text',text:'Gmail authorized read: '+JSON.stringify({ message_id:'id1',account_email:'owner@example.com',draft:true }),
    }] } }]
    let n=0
    const call=(name:string,args:unknown)=>ctx.tools.execute({ name,arguments:args,signal:new AbortController().signal,
      callId:`guard-${++n}` as never,agent:{ ctx,session:{ events,header:{} } } as never })
    expect((await call('gmail_read',{ message_id:'id1',account_email:'owner@example.com' })).isError).toBe(false)
    expect((await call('gmail_read',{ message_id:'id2',account_email:'owner@example.com' })).isError).toBe(true)
    expect((await call('gmail_send',{})).isError).toBe(true)
    expect((await call('write',{})).isError).toBe(true)
    expect(dispatched).toEqual(['gmail_read'])
  }finally{await ctx.fiber.dispose()}
})
