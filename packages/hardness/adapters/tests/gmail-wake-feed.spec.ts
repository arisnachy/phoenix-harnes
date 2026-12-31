import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryWakeStore, WakeEngine, WakeDeferredError, type WakeExecution } from '../src/wake-engine.ts'
import { GmailWakeFeed, GmailWakeLedger, gmailAccountHash, createGmailBrokerFeedSource, type GmailFeedSource } from '../src/gmail-wake-feed.ts'

let directory:string, path:string
let owner='owner@example.com', historyId='100', profileCalls=0, historyCalls:string[], metadataCalls:string[]
let expired=false, failRead=false
let rows: { id:string; messages:{ id:string;threadId:string }[] }[]
let seen:WakeExecution[], engine:WakeEngine
let sequence=0
const source:GmailFeedSource={
  async profile(){profileCalls++;return { email:owner,historyId }},
  async history(email,start){expect(email).toBe(owner);historyCalls.push(start);if(failRead)throw Error('temporary');return expired ? { expired:true } : {
    expired:false,historyId,records:rows.filter(row=>BigInt(row.id)>BigInt(start)),
  }},
  async metadata(email,id){expect(email).toBe(owner);metadataCalls.push(id);return { id,threadId:'thread-'+id,sender:'sender@example.com',subject:'Invoice',automatic:false,eligible:true }},
}
async function create(account=owner,subject?:string){
  return engine.create({ title:'Watch',source:'gmail',eventType:'email.received',mode:'notify',createdBy:'user',
    targetAgentId:'owner-chat',instruction:'Notify only',gmailAccountHash:gmailAccountHash(account),
    matchers:subject===undefined?[]:[{ field:'subject',operator:'contains',value:subject }] })
}
const feed=()=>new GmailWakeFeed(engine,new GmailWakeLedger(path),source)
beforeEach(async()=>{
  directory=await mkdtemp(join(tmpdir(),'phoenix-gmail-feed-'));path=join(directory,'cursor.json')
  owner='owner@example.com';historyId='100';profileCalls=0;historyCalls=[];metadataCalls=[];rows=[];seen=[];expired=false;failRead=false
  engine=new WakeEngine(new MemoryWakeStore(),{ execute:async (event)=>{seen.push(event);return { summary:'notified' }} },{ id:()=>`watch-${++sequence}` })
})
afterEach(async()=>{await rm(directory,{ recursive:true,force:true })})

describe('consent-bound incremental local Gmail notifications',()=>{
  it('does nothing without a bound rule and baselines a newly authorized watch without processing old mail',async()=>{
    await engine.create({ title:'Generic',source:'gmail',eventType:'email.received',createdBy:'harness',instruction:'Other' })
    await feed().poll();expect(profileCalls).toBe(0)
    rows=[{ id:'99',messages:[{ id:'old',threadId:'thread-old' }] }]
    const rule=await create();await feed().poll()
    expect(historyCalls).toEqual([]);expect(metadataCalls).toEqual([]);expect(seen).toEqual([])
    expect((await new GmailWakeLedger(path).list()).find(x=>x.triggerId===rule.id)?.cursor).toBe('100')
  })
  it('delivers only new matching messages, deduplicates duplicate records and persists its cursor across recreation',async()=>{
    const rule=await create(owner,'invoice');await feed().poll()
    historyId='104';rows=[{ id:'101',messages:[{ id:'a',threadId:'thread-a' }] },
      { id:'102',messages:[{ id:'a',threadId:'thread-a' }] },{ id:'103',messages:[{ id:'b',threadId:'thread-b' }] }]
    await feed().poll();expect(seen.map(x=>x.event.attributes.message_id)).toEqual(['a','b'])
    expect(seen.every(x=>x.trigger.id===rule.id&&x.trigger.mode==='notify')).toBe(true)
    expect(metadataCalls).toEqual(['a','b'])
    expect((await new GmailWakeLedger(path).list())[0]?.cursor).toBe('104')
    await feed().poll();expect(seen).toHaveLength(2);expect(historyCalls).toEqual(['100'])
  })
  it('does not read a replacement account, preserves cursor on temporary read errors, and exposes an expired cursor instead of backfilling',async()=>{
    const rule=await create();await feed().poll();owner='other@example.com';historyId='400'
    await feed().poll();expect(historyCalls).toEqual([])
    expect((await new GmailWakeLedger(path).list())[0]?.issue).toBe('account-changed')
    owner='owner@example.com';historyId='105';failRead=true;await feed().poll()
    expect((await new GmailWakeLedger(path).list())[0]?.cursor).toBe('100')
    failRead=false;expired=true;await feed().poll()
    expect((await new GmailWakeLedger(path).list())[0]).toMatchObject({ triggerId:rule.id,cursor:'100',issue:'history-expired' })
    expect(seen).toEqual([])
    expired=false;await feed().poll();expect(historyCalls).toEqual(['100','100'])
  })
  it('is conservative about an interrupted emission without a completed wake receipt',async()=>{
    const rule=await create();await feed().poll()
    const ledger=new GmailWakeLedger(path)
    const previous=(await ledger.list())[0]!
    await ledger.put({ ...previous,pending:{ eventId:'a'.repeat(64),recordId:'101' } })
    historyId='101';rows=[{ id:'101',messages:[{ id:'a',threadId:'thread-a' }] }]
    await feed().poll();expect(seen).toHaveLength(0);expect(historyCalls).toHaveLength(0)
    expect((await ledger.list())[0]).toMatchObject({ triggerId:rule.id,cursor:'100',issue:'delivery-uncertain' })
  })
})
it('uses the fixed Gmail API, binds subsequent reads to the exact enrolled mailbox, and requests metadata only',async()=>{
  const calls:{ service:string;path:string;method?:string }[]=[]
  const provider=createGmailBrokerFeedSource(()=>({ request:async (req)=>{
    calls.push(req)
    const body=req.path.includes('/profile')?{ emailAddress:'Owner@example.com',historyId:'100' }
      :req.path.includes('/history?')?{ historyId:'105',history:[{ id:'101',messagesAdded:[{ message:{ id:'m1',threadId:'t1' } }] }] }
        :{ id:'m1',threadId:'t1',labelIds:['INBOX'],payload:{ headers:[{ name:'From',value:'A Person <sender@example.com>' },
          { name:'Subject',value:'Quarterly invoice' },{ name:'Auto-Submitted',value:'auto-generated' }] } }
    return { status:200,ok:true,body:JSON.stringify(body) }
  } }))
  expect(await provider.profile()).toEqual({ email:'owner@example.com',historyId:'100' })
  expect(await provider.history('owner@example.com','100')).toMatchObject({ expired:false,historyId:'105',records:[{ id:'101',messages:[{ id:'m1',threadId:'t1' }] }] })
  expect(await provider.metadata('owner@example.com','m1')).toMatchObject({ eligible:true,sender:'sender@example.com',subject:'Quarterly invoice',automatic:true })
  expect(calls).toHaveLength(3)
  expect(calls.every(x=>x.service==='gmail'&&(x.method===undefined||x.method==='GET'))).toBe(true)
  expect(calls[1]?.path).toContain('users/owner%40example.com/history?')
  expect(calls[1]?.path).toContain('startHistoryId=100')
  expect(calls[1]?.path).toContain('historyTypes=messageAdded')
  expect(calls[2]?.path).toContain('users/owner%40example.com/messages/m1?')
  expect(calls[2]?.path).toContain('format=metadata')
  expect(calls[2]?.path).not.toContain('format=full')
})
it('retries a known pre-dispatch foreground deferral without losing mail or duplicating a notification',async()=>{
  let busy=true,delivered=0
  engine=new WakeEngine(new MemoryWakeStore(),{ execute:async()=>{if(busy)throw new WakeDeferredError('foreground busy');delivered++;return {}} })
  await create();await feed().poll()
  historyId='101';rows=[{ id:'101',messages:[{ id:'m1',threadId:'thread-m1' }] }]
  await feed().poll();expect(delivered).toBe(0)
  expect((await new GmailWakeLedger(path).list())[0]).toMatchObject({ cursor:'100',issue:'foreground-busy' })
  busy=false;await feed().poll();expect(delivered).toBe(1)
  expect((await new GmailWakeLedger(path).list())[0]?.cursor).toBe('101')
  await feed().poll();expect(delivered).toBe(1)
})
it('recovers a completed Wake receipt after a cursor write was interrupted, without notifying twice',async()=>{
  const rule=await create();await feed().poll();historyId='101';rows=[{ id:'101',messages:[{ id:'m1',threadId:'thread-m1' }] }]
  await feed().poll();expect(seen).toHaveLength(1)
  const ledger=new GmailWakeLedger(path),complete=(await ledger.list())[0]!,eventId=seen[0]!.event.id
  await ledger.put({ ...complete,cursor:'100',seen:[],pending:{ eventId,recordId:'101' },issue:'delivery-uncertain' })
  await feed().poll();expect(seen).toHaveLength(1)
  expect((await ledger.list())[0]).toMatchObject({ triggerId:rule.id,cursor:'101',seen:[eventId] })
  expect((await ledger.list())[0]?.pending).toBeUndefined()
})

it('does not advance past an out-of-order provider page, or notify from deleted/non-inbox messages',async()=>{
  await create();await feed().poll();historyId='104'
  rows=[{ id:'103',messages:[{ id:'b',threadId:'thread-b' }] },{ id:'102',messages:[{ id:'a',threadId:'thread-a' }] }]
  await feed().poll();expect(seen).toEqual([]);expect(metadataCalls).toEqual([])
  expect((await new GmailWakeLedger(path).list())[0]?.cursor).toBe('100')
  const filtered:GmailFeedSource={ ...source,metadata:async()=>undefined }
  rows=[{ id:'102',messages:[{ id:'a',threadId:'thread-a' }] }]
  await new GmailWakeFeed(engine,new GmailWakeLedger(path),filtered).poll()
  expect(seen).toEqual([]);expect((await new GmailWakeLedger(path).list())[0]?.cursor).toBe('104')
})

it('handles paginated history in order and checkpoints past all verified message records',async()=>{
  await create();await feed().poll();historyId='104'
  const tokens:(string|undefined)[]=[]
  const paged:GmailFeedSource={ ...source,history:async(_account,_start,token)=>{
    tokens.push(token);return token===undefined?{ expired:false,historyId:'104',next:'page-2',records:[{ id:'101',messages:[{ id:'a',threadId:'thread-a' }] }] }
      :{ expired:false,historyId:'104',records:[{ id:'103',messages:[{ id:'b',threadId:'thread-b' }] }] }
  } }
  await new GmailWakeFeed(engine,new GmailWakeLedger(path),paged).poll()
  expect(tokens).toEqual([undefined,'page-2']);expect(seen.map(row=>row.event.attributes.message_id)).toEqual(['a','b'])
  expect((await new GmailWakeLedger(path).list())[0]?.cursor).toBe('104')
})
it('bounds one polling cycle and resumes the partially handled history record without losing messages',async()=>{
  await create();await feed().poll();historyId='101'
  rows=[{ id:'101',messages:Array.from({ length:12 },(_,i)=>({ id:'m'+String(i),threadId:'thread-m'+String(i) })) }]
  await feed().poll();expect(seen).toHaveLength(8)
  expect((await new GmailWakeLedger(path).list())[0]).toMatchObject({ cursor:'100',issue:'page-limit' })
  await feed().poll();expect(seen).toHaveLength(12);expect(new Set(seen.map(row=>row.event.id)).size).toBe(12)
  expect((await new GmailWakeLedger(path).list())[0]?.cursor).toBe('101')
})
