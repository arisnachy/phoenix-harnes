import { afterEach, describe, expect, it, vi } from 'vitest'
import { startDesktopWindowPresence } from '../src/desktop-window-presence.ts'

function fixture() {
  vi.useFakeTimers({ toFake:['Date','setInterval','clearInterval'] })
  const reload=vi.fn(), close=vi.fn(), stored=new Map<string,string>()
  const listeners=new Map<string,(event?:{ persisted?:boolean })=>void>()
  const docListeners=new Map<string,()=>void>()
  const win={ location:{ reload }, close, setInterval,
    addEventListener:(name:string,fn:(event?:{ persisted?:boolean })=>void)=>{listeners.set(name,fn)},
    removeEventListener:(name:string)=>{listeners.delete(name)} }
  const root={ textContent:'' } as HTMLElement
  let draft=''
  let result = { primary:true,generation:'first',refresh:'first' }
  const fetch=vi.fn(async (_url:string, init:RequestInit)=>{
    if(typeof init.body!=='string')throw Error('Missing fixture body')
    const action=JSON.parse(init.body) as { action:string }
    return { ok:true,json:async()=>action.action==='pulse'?result:{ ok:true } }
  })
  class Element { readonly isFixture = true }
  vi.stubGlobal('HTMLElement',Element)
  vi.stubGlobal('HTMLTextAreaElement',Element)
  vi.stubGlobal('HTMLInputElement',Element)
  vi.stubGlobal('document',{ activeElement:null,visibilityState:'visible',
    addEventListener:(name:string,fn:()=>void)=>{docListeners.set(name,fn)},
    removeEventListener:(name:string)=>{docListeners.delete(name)},
    querySelectorAll:()=>draft?[{ value:draft,getClientRects:()=>[{}] }]:[] })
  vi.stubGlobal('location',{ protocol:'http:',port:'3080',hostname:'127.0.0.1' })
  vi.stubGlobal('window',win)
  vi.stubGlobal('sessionStorage',{ getItem:(key:string)=>stored.get(key)??null,setItem:(key:string,value:string)=>stored.set(key,value) })
  vi.stubGlobal('performance',{ getEntriesByType:()=>[{ type:'navigate' }] })
  vi.stubGlobal('fetch',fetch)
  return { root,reload,close,fetch,listeners,docListeners,change:(value:typeof result)=>{result=value},draft:(value:string)=>{draft=value} }
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()})
describe('Desktop browser presence',()=>{
  it('keeps an unmounted duplicate countable when the browser refuses its best-effort close',async()=>{
    const f=fixture()
    f.change({ primary:false,generation:'first',refresh:'first' })
    expect(await startDesktopWindowPresence(f.root)).toBe(false)
    const start=f.fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.fetch.mock.calls.length).toBeGreaterThan(start)
    expect(f.reload).not.toHaveBeenCalled()
    f.listeners.get('pagehide')?.()
    expect(f.fetch.mock.calls.some(([,init])=>typeof init.body==='string'&&init.body.includes('"action":"release"'))).toBe(true)
  })

  it('lets an empty duplicate reload once if it becomes the only registered primary',async()=>{
    const f=fixture()
    f.change({ primary:false,generation:'first',refresh:'first' })
    expect(await startDesktopWindowPresence(f.root)).toBe(false)
    f.change({ primary:true,generation:'second',refresh:'second' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledOnce()
  })
  it('does not mount a duplicate or its workspace and closes only its own empty view',async()=>{
    const f=fixture()
    f.change({ primary:false,generation:'first',refresh:'first' })
    expect(await startDesktopWindowPresence(f.root)).toBe(false)
    expect(f.close).toHaveBeenCalledOnce()
    expect(f.root.textContent).toContain('PHOENIX')
  })
  it('reuses the same view and refreshes exactly once after a real Host generation change, preserving active drafts',async()=>{
    const f=fixture()
    expect(await startDesktopWindowPresence(f.root)).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).not.toHaveBeenCalled()
    f.change({ primary:true,generation:'second',refresh:'first' })
    f.draft('Texto no enviado')
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).not.toHaveBeenCalled()
    f.draft('')
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.reload).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.reload).toHaveBeenCalledOnce()
    f.listeners.get('pagehide')?.()
    expect(f.fetch.mock.calls.some(([,init])=>typeof init.body==='string'&&init.body.includes('"action":"release"'))).toBe(false)
  })
  it('renews immediately when visible or online instead of waiting for a throttled background timer',async()=>{
    const f=fixture()
    expect(await startDesktopWindowPresence(f.root)).toBe(true)
    f.change({ primary:true,generation:'second',refresh:'first' })
    f.docListeners.get('visibilitychange')?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.reload).toHaveBeenCalledOnce()
  })
  it('preserves the lease on bfcache suspension and renews when the same page is restored',async()=>{
    const f=fixture()
    expect(await startDesktopWindowPresence(f.root)).toBe(true)
    f.listeners.get('pagehide')?.({ persisted:true })
    expect(f.fetch.mock.calls.some(([,init])=>typeof init.body==='string'&&init.body.includes('"action":"release"'))).toBe(false)
    f.change({ primary:true,generation:'second',refresh:'first' })
    f.listeners.get('pageshow')?.({ persisted:true })
    await vi.advanceTimersByTimeAsync(0)
    expect(f.reload).toHaveBeenCalledOnce()
  })
  it('releases its previously verified presence when the actual window leaves',async()=>{
    const f=fixture()
    expect(await startDesktopWindowPresence(f.root)).toBe(true)
    f.listeners.get('pagehide')?.()
    expect(f.fetch.mock.calls.some(([,init])=>typeof init.body==='string'&&init.body.includes('"action":"release"'))).toBe(true)
  })
})
