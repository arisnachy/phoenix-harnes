import { describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DesktopWindowLease, allowLocalWindowRequest, handleDesktopWindowRequest,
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
  it('never retains a launch reservation forever when an opener fails',()=>{
    const f=fixture()
    const lease=new DesktopWindowLease(f.store,f.clock)
    expect(lease.requestOpen()).toBe('open')
    f.advance(16_000)
    expect(lease.requestOpen()).toBe('open')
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
    expect((await request({ action:'release',id:a },'https://example.invalid')).status).toBe(403)
    expect((await request({ action:'reopen' })).body).toEqual({ decision:'reused' })
    expect((await request({ action:'release',id:a })).body).toEqual({ ok:true })
    expect((await request({ action:'reopen' })).body).toEqual({ decision:'open' })
  }finally{await new Promise<void>(resolve=>server.close(()=>{resolve()}))}
})
