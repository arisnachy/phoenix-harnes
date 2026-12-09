import { expect,it,vi } from 'vitest'
import { WorkspaceManager } from '../src/client/workspaces/manager.ts'
import { SessionManager } from '../src/client/sessions/manager.ts'
import { FakeApiClient,fakeRemote,err,ok } from './fake-api.client.ts'
for(const kind of ['workspace','session'] as const){
  function bench(items:never[]=[],errorCode='internal'){
    const api=new FakeApiClient(),m=kind==='workspace'?new WorkspaceManager(api):new SessionManager(api,fakeRemote())
    let up=false,n=0;const source=async()=>{n++;return up?ok({ items }):err({ code:errorCode as 'internal',message:'startup',details:{} })}
    api.onList=source;api.onWorkspaceList=source
    return { m,ready:()=>{up=true},count:()=>n,snapshot:()=>m instanceof WorkspaceManager?m.getSnapshot():m.getListSnapshot() }
  }
  it(kind+' recovers without reconnect beyond the initial budget and stops for an actually empty baseline',async()=>{
    vi.useFakeTimers();try{const b=bench();b.m.handleConnected();await vi.advanceTimersByTimeAsync(10_000)
      expect(b.count()).toBe(5);expect(b.snapshot().phase).toBe('pending');b.ready()
      await vi.advanceTimersByTimeAsync(30_000);expect(b.snapshot().phase).toBe('ready');expect(b.count()).toBe(6)
      await vi.advanceTimersByTimeAsync(90_000);expect(b.count()).toBe(6)
    }finally{vi.useRealTimers()}
  })
  it(kind+' restores the real synthetic membership/identity only after a successful late baseline',async()=>{
    vi.useFakeTimers();try{
      const row=kind==='workspace'?{ workspaceId:'w',title:'w',path:'/w',sessionIds:['s'],createdAt:'2026-01-01',updatedAt:'2026-01-01' }:{ sessionId:'s',cwd:'/w',running:false,updatedAt:1,blank:true }
      const b=bench([row] as never[]);b.m.handleConnected();await vi.advanceTimersByTimeAsync(10_000);expect(b.snapshot().phase).toBe('pending')
      b.ready();await vi.advanceTimersByTimeAsync(30_000);expect(b.snapshot().phase).toBe('ready');expect(b.snapshot().items[0]).toMatchObject(kind==='workspace'?{ workspaceId:'w',sessionIds:['s'] }:{ sessionId:'s' })
    }finally{vi.useRealTimers()}
  })
  it(kind+' does not keep probing a permanent error',async()=>{
    vi.useFakeTimers();try{const b=bench([],'permission-denied');b.m.handleConnected();await vi.advanceTimersByTimeAsync(120_000);expect(b.count()).toBe(5);expect(b.snapshot().phase).toBe('pending')}finally{vi.useRealTimers()}
  })
  it(kind+' stops pending recovery at disconnect; next connection recovers once',async()=>{
    vi.useFakeTimers();try{const b=bench();b.m.handleConnected();await vi.advanceTimersByTimeAsync(10_000);b.m.handleDisconnected();b.ready()
      await vi.advanceTimersByTimeAsync(90_000);expect(b.count()).toBe(5)
      b.m.handleConnected();await vi.advanceTimersByTimeAsync(0);expect(b.count()).toBe(6);expect(b.snapshot().phase).toBe('ready')
    }finally{vi.useRealTimers()}
  })
}
