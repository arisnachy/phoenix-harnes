import { describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DesktopWindowLease, allowLocalWindowRequest, handleDesktopWindowRequest, isManagedDesktopHandoff,
  type WindowLeaseState } from '../src/desktop-window-lease.ts'

const a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const b='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
function fixture(){
  let now=100_000
  let state:WindowLeaseState|undefined
  const store={ load:()=>state,save:(value:WindowLeaseState)=>{state=value} }
  return { store,clock:()=>now,advance:(ms:number)=>{now+=ms} }
}
describe('Phoenix desktop single window lease',()=>{
  it('counts recently registered own tabs including rejected duplicates without exposing identities or physical window totals',()=>{
    const f=fixture(), lease=new DesktopWindowLease(f.store,f.clock)
    const c='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    expect(lease.pulse(a,'chrome').primary).toBe(true)
    expect(lease.pulse(b,'edge').primary).toBe(false)
    expect(lease.pulse(c,'chrome').primary).toBe(false)
    const status=lease.presenceStatus()
    expect(status).toMatchObject({ recentViews:3,primaryViews:1,duplicateViews:2,
      byBrowser:{ chrome:2,edge:1,other:0 },physicalWindowCount:null,exactTotal:false })
    expect(JSON.stringify(status)).not.toContain(a)
    expect(JSON.stringify(status)).not.toContain(b)
    lease.pulse(b,'edge')
    expect(lease.presenceStatus().recentViews).toBe(3)
    lease.release(b)
    expect(lease.presenceStatus().recentViews).toBe(2)
    f.advance(100_000)
    expect(lease.presenceStatus()).toMatchObject({ recentViews:0,primaryViews:0,duplicateViews:0 })
  })

  it('caps untrusted heartbeats and normalizes an unknown browser without exposing identifiers',()=>{
    const f=fixture(),lease=new DesktopWindowLease(f.store,f.clock)
    lease.pulse(a,'chrome')
    for(let index=0;index<140;index++){
      const id='bbbbbbbb-bbbb-4bbb-8bbb-'+index.toString(16).padStart(12,'0')
      lease.pulse(id,'unknown-browser' as never)
    }
    expect(lease.presenceStatus()).toMatchObject({ recentViews:128,primaryViews:1,duplicateViews:127,
      byBrowser:{ chrome:1,edge:0,other:127 } })
    expect(JSON.stringify(lease.presenceStatus())).not.toContain('unknown-browser')
  })
  it('opens once when absent, reserves the launch against concurrent clicks and refreshes the verified existing window',()=>{
    const f=fixture()
    const lease=new DesktopWindowLease(f.store,f.clock)
    expect(lease.requestOpen()).toBe('open')
    expect(lease.requestOpen()).toBe('opening')
    const pulse=lease.pulse(a)
    expect(pulse.primary).toBe(true)
    expect(lease.requestOpen()).toBe('reused')
    expect(lease.pulse(a).refresh).not.toBe(pulse.refresh)
    expect(lease.pulse(b).primary).toBe(false)
    expect(lease.pulse(a).primary).toBe(true)
  })
  it('keeps the browser lease across a verified Host restart, emits a fresh generation without opening another tab',()=>{
    const f=fixture()
    const first=new DesktopWindowLease(f.store,f.clock)
    const previous=first.pulse(a)
    f.advance(20_000)
    const restarted=new DesktopWindowLease(f.store,f.clock)
    expect(restarted.requestOpen(false)).toBe('reused')
    expect(restarted.pulse(a).generation).not.toBe(previous.generation)
    expect(restarted.pulse(b).primary).toBe(false)
  })
  it('reuses an inactive browser during a managed update even after a six-minute timer suspension',()=>{
    const f=fixture()
    const first=new DesktopWindowLease(f.store,f.clock)
    const previous=first.pulse(a)
    f.advance(360_000)
    const restarted=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:true })
    expect(restarted.requestOpen(false)).toBe('reused')
    expect(restarted.pulse(b).primary).toBe(false)
    expect(restarted.pulse(a).generation).not.toBe(previous.generation)
    expect(restarted.pulse(a).primary).toBe(true)
    expect(restarted.pulse(b).primary).toBe(false)
  })
  it('keeps a known browser through an overnight suspension during a verified managed update',()=>{
    const f=fixture();new DesktopWindowLease(f.store,f.clock).pulse(a)
    f.advance(8*60*60_000)
    const restarted=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:true })
    expect(restarted.requestOpen(false)).toBe('reused')
    expect(restarted.pulse(a).primary).toBe(true)
  })
  it('does not reuse a closed, invalid or too-old window on a managed update',()=>{
    for(const elapsed of [0,8*24*60*60_000]){
      const f=fixture(),first=new DesktopWindowLease(f.store,f.clock)
      first.pulse(a)
      if(elapsed===0)first.release(a)
      f.advance(elapsed)
      const restarted=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:true })
      expect(restarted.requestOpen(false)).toBe('open')
    }
  })
  it('a cold start or explicit user launcher retains the normal stale-window recovery',()=>{
    const f=fixture();new DesktopWindowLease(f.store,f.clock).pulse(a)
    f.advance(360_000)
    expect(new DesktopWindowLease(f.store,f.clock).requestOpen(false)).toBe('open')
    const second=fixture();new DesktopWindowLease(second.store,second.clock).pulse(a)
    second.advance(360_000)
    const handoff=new DesktopWindowLease(second.store,second.clock,{ managedHandoff:true })
    expect(handoff.requestOpen(false)).toBe('reused')
    expect(handoff.requestOpen(true)).toBe('open')
  })
  it('releases only the exact primary window and reopens a genuinely missing or expired one',()=>{
    const f=fixture()
    const lease=new DesktopWindowLease(f.store,f.clock)
    lease.pulse(a)
    lease.release(b)
    expect(lease.requestOpen()).toBe('reused')
    lease.release(a)
    expect(lease.requestOpen()).toBe('open')
    expect(lease.pulse(b).primary).toBe(true)
    f.advance(91_000)
    expect(lease.requestOpen()).toBe('open')
  })
  it('lets a recovered window release safely and a bounded recovery claim expire',()=>{
    const f=fixture();new DesktopWindowLease(f.store,f.clock).pulse(a)
    f.advance(360_000)
    const restarted=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:true })
    restarted.release(a)
    expect(restarted.requestOpen(false)).toBe('open')
    expect(restarted.pulse(b).primary).toBe(true)
    f.advance(360_000)
    const next=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:true })
    expect(next.requestOpen(false)).toBe('reused')
    expect(next.pulse(a).primary).toBe(false)
    f.advance(91_000)
    expect(next.pulse(a).primary).toBe(true)
  })
  it('does not open another tab on managed restart while a previous auto-open never registered',()=>{
    const f=fixture(),first=new DesktopWindowLease(f.store,f.clock)
    expect(first.requestOpen(false)).toBe('open')
    f.advance(360_000)
    const restarted=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:true })
    expect(restarted.requestOpen(false)).toBe('opening')
    expect(restarted.requestOpen(false)).toBe('opening')
    // Explicit recovery still opens when the ordinary launch reservation has expired.
    expect(restarted.requestOpen(true)).toBe('open')
    expect(restarted.pulse(a).primary).toBe(true)
  })
  it('never suppresses a cold start or confirmed failed opener due to an old attempted launch',()=>{
    const cold=fixture();new DesktopWindowLease(cold.store,cold.clock).requestOpen(false)
    cold.advance(360_000)
    expect(new DesktopWindowLease(cold.store,cold.clock).requestOpen(false)).toBe('open')
    const failed=fixture(),first=new DesktopWindowLease(failed.store,failed.clock)
    first.requestOpen(false);first.openFailed();failed.advance(360_000)
    expect(new DesktopWindowLease(failed.store,failed.clock,{ managedHandoff:true }).requestOpen(false)).toBe('open')
  })
  it('never retains a launch reservation forever when an opener fails',()=>{
    const f=fixture()
    const lease=new DesktopWindowLease(f.store,f.clock)
    expect(lease.requestOpen()).toBe('open')
    f.advance(16_000)
    expect(lease.requestOpen()).toBe('open')
  })
  it('recognizes only a current prepared replacement of the exact verified runtime, never a cold or unrelated launch',()=>{
    const now=Date.parse('2026-12-31T05:47:00.000Z'),target='b'.repeat(40)
    const runtime='C:/Phoenix/active'
    const active={ schema:1,target,path:runtime,previousHealthyPath:'C:/Phoenix/previous',activatedAt:new Date(now-5000).toISOString(),healthyAt:null }
    const state={ status:'restarting',phase:'restart',target,at:new Date(now-10000).toISOString() }
    expect(isManagedDesktopHandoff(active,state,runtime,now)).toBe(true)
    expect(isManagedDesktopHandoff({ ...active,healthyAt:new Date(now).toISOString() },state,runtime,now)).toBe(false)
    expect(isManagedDesktopHandoff({ ...active,previousHealthyPath:runtime },state,runtime,now)).toBe(false)
    expect(isManagedDesktopHandoff(active,{ ...state,target:'a'.repeat(40) },runtime,now)).toBe(false)
    expect(isManagedDesktopHandoff(active,state,runtime,now+900000)).toBe(false)
    expect(isManagedDesktopHandoff(active,state,'C:/Phoenix/wrong',now)).toBe(false)
  })
  it('uses the actual supervisor receipt, which omits healthyAt before starting a new Host',()=>{
    const now=Date.parse('2026-12-31T06:43:14.000Z'),target='b'.repeat(40),runtime='C:/Phoenix/active'
    const active={ schema:1,target,path:runtime,previousHealthyPath:'C:/Phoenix/previous',activatedAt:'2026-12-31T06:43:10.327Z' }
    const state={ status:'restarting',phase:'restart',target,at:'2026-12-31T06:37:48.143Z' }
    expect(isManagedDesktopHandoff(active,state,runtime,now)).toBe(true)
    expect(isManagedDesktopHandoff(active,{ ...state,target:'a'.repeat(40) },runtime,now)).toBe(false)
  })
  it('recovers a verified late registration after the actual same Host health checkpoint',()=>{
    const now=Date.parse('2026-12-31T06:44:18.000Z'),target='b'.repeat(40),runtime='C:/Phoenix/active'
    const active={ schema:1,target,path:runtime,previousHealthyPath:'C:/Phoenix/previous',activatedAt:'2026-12-31T06:43:10.327Z',
      healthyAt:'2026-12-31T06:44:10.865Z',hostPid:31452,launchIdentity:{ sourceHead:target } }
    const state={ status:'current',phase:'idle',current:target,at:'2026-12-31T06:44:17.000Z' }
    const launch={ pid:31452,startedAt:Date.parse('2026-12-31T06:43:12.379Z') }
    expect(isManagedDesktopHandoff(active,state,runtime,now,launch)).toBe(true)
    // The real previous update opened a browser but never got a heartbeat.
    // Its expired reservation must not cause another automatic browser open.
    const f=fixture(),old=new DesktopWindowLease(f.store,f.clock)
    expect(old.requestOpen(false)).toBe('open')
    f.advance(23*60_000)
    const replacement=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:isManagedDesktopHandoff(active,state,runtime,now,launch) })
    expect(replacement.requestOpen(false)).toBe('opening')
    expect(replacement.requestOpen(true)).toBe('open')
    expect(isManagedDesktopHandoff(active,state,runtime,now,{ ...launch,pid:99 })).toBe(false)
    expect(isManagedDesktopHandoff(active,state,runtime,now,{ ...launch,startedAt:now-2000 })).toBe(false)
    expect(isManagedDesktopHandoff({ ...active,launchIdentity:{ sourceHead:'a'.repeat(40) } },state,runtime,now,launch)).toBe(false)
    expect(isManagedDesktopHandoff(active,{ ...state,current:'a'.repeat(40) },runtime,now,launch)).toBe(false)
  })
  it('rejects untrusted remote and cross-site presence calls',()=>{
    const headers={ host:'127.0.0.1:3080',origin:'http://127.0.0.1:3080','x-phoenix-desktop-window':'1' }
    expect(allowLocalWindowRequest('127.0.0.1',headers,3080)).toBe(true)
    expect(allowLocalWindowRequest('192.168.1.20',headers,3080)).toBe(false)
    expect(allowLocalWindowRequest('127.0.0.1',{ ...headers,origin:'https://example.invalid' },3080)).toBe(false)
    expect(allowLocalWindowRequest('127.0.0.1',{ ...headers,'x-phoenix-desktop-window':undefined },3080)).toBe(false)
  })
})

it('uses the real local HTTP handler to reserve one open and request an existing view refresh', async () => {
  const f=fixture()
  const lease=new DesktopWindowLease(f.store,f.clock)
  const server=createServer((req,res)=>{void handleDesktopWindowRequest(lease,(server.address() as AddressInfo).port,req,res)})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const request=async(data:object,origin=base)=>{
    const r=await fetch(base+'/phoenix-desktop-window',{ method:'POST',
      headers:{ 'content-type':'application/json',origin,'x-phoenix-desktop-window':'1' },
      body:JSON.stringify(data) })
    const body:unknown=await r.json()
    if(body===null||typeof body!=='object'||Array.isArray(body))throw Error('Invalid fixture response')
    return { status:r.status,body:body as Record<string,unknown> }
  }
  try{
    expect((await request({ action:'reopen' })).body).toEqual({ decision:'open' })
    expect((await request({ action:'reopen' })).body).toEqual({ decision:'opening' })
    const first=(await request({ action:'pulse',id:a })).body
    expect(first.primary).toBe(true)
    expect((await request({ action:'reopen' })).body).toEqual({ decision:'reused' })
    expect((await request({ action:'pulse',id:a })).body.refresh).not.toBe(first.refresh)
    expect((await request({ action:'pulse',id:b })).body.primary).toBe(false)
    const observed=await request({ action:'status' })
    expect(observed.status).toBe(200)
    expect(observed.body).toMatchObject({ recentViews:2,duplicateViews:1,physicalWindowCount:null,exactTotal:false })
    expect(JSON.stringify(observed.body)).not.toContain(a)
    expect((await request({ action:'status' },'https://example.invalid')).status).toBe(403)
    expect((await request({ action:'release',id:a },'https://example.invalid')).status).toBe(403)
    expect((await request({ action:'reopen' })).body).toEqual({ decision:'reused' })
    expect((await request({ action:'release',id:a })).body).toEqual({ ok:true })
    expect((await request({ action:'reopen' })).body).toEqual({ decision:'open' })
  }finally{await new Promise<void>(resolve=>server.close(()=>{resolve()}))}
})

// Actual HTTP requests across a replaced listener, without touching the installed Host.
it('retains one browser identity through a suspended-timer managed HTTP handoff',async()=>{
  const f=fixture()
  async function listener(lease:DesktopWindowLease){
    const server=createServer((req,res)=>{void handleDesktopWindowRequest(lease,(server.address() as AddressInfo).port,req,res)})
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return { close:()=>new Promise<void>(resolve=>server.close(()=>{resolve()})),request:async(data:object)=>{
      const res=await fetch(base+'/phoenix-desktop-window',{ method:'POST',
        headers:{ 'content-type':'application/json',origin:base,'x-phoenix-desktop-window':'1' },body:JSON.stringify(data) })
      const result:unknown=await res.json()
      return result
    } }
  }
  const original=new DesktopWindowLease(f.store,f.clock),first=await listener(original)
  let generation:unknown
  try{
    expect(await first.request({ action:'pulse',id:a })).toMatchObject({ primary:true })
    generation=original.generation
  }finally{await first.close()}
  f.advance(360_000)
  const restarted=new DesktopWindowLease(f.store,f.clock,{ managedHandoff:true }),second=await listener(restarted)
  try{
    expect(restarted.requestOpen(false)).toBe('reused')
    expect(await second.request({ action:'pulse',id:b })).toMatchObject({ primary:false })
    expect(await second.request({ action:'pulse',id:a })).toMatchObject({ primary:true,generation:restarted.generation })
    expect(restarted.generation).not.toBe(generation)
    expect(await second.request({ action:'reopen' })).toEqual({ decision:'reused' })
  }finally{await second.close()}
})
