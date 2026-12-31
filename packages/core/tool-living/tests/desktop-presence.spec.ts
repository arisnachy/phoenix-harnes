import { describe, expect, it, vi } from 'vitest'
import * as presence from '../src/desktop-presence.ts'

const valid = {
  schema: 'phoenix.desktop-presence.v1', recentViews: 3, primaryViews: 1, duplicateViews: 2,
  byBrowser: { chrome: 2, edge: 1, other: 0 }, physicalWindowCount: null, exactTotal: false, recentSeconds: 90,
}
describe('PHOENIX own desktop browser presence', () => {
  it('reports only recent self-registered tabs through the fixed local endpoint', async () => {
    const calls: string[] = []
    const fetcher = async (url: string, init: RequestInit) => {
      calls.push(url)
      expect(init.method).toBe('POST')
      expect(init.redirect).toBe('error')
      if(typeof init.body!=='string')throw Error('Invalid body')
      expect(JSON.parse(init.body)).toEqual({ action: 'status' })
      return new Response(JSON.stringify(valid), { status: 200 })
    }
    expect(await presence.readDesktopPresence({ platform: 'win32', supervised: true, fetcher }))
      .toMatchObject({ ...valid, status: 'observed_recently' })
    expect(calls).toEqual(['http://127.0.0.1:3080/phoenix-desktop-window'])
  })
  it('never reports invented exact physical windows or incompatible, inconsistent counts', async () => {
    const corrupted = { ...valid, exactTotal: true, physicalWindowCount: 7, secret: 'do not leak' }
    const fetcher = async () => new Response(JSON.stringify(corrupted), { status: 200 })
    const result = await presence.readDesktopPresence({ platform: 'win32', supervised: true, fetcher })
    expect(result).toMatchObject({ status: 'unavailable' })
    expect(JSON.stringify(result)).not.toContain('do not leak')
    expect(JSON.stringify(result)).not.toContain('physicalWindowCount":7')
  })
  it('strips extra fields from valid aggregates and rejects impossible tab arithmetic', async () => {
    const validExtra = async () => new Response(JSON.stringify({ ...valid, unsafeUrl: 'private-url' }), { status: 200 })
    const result = await presence.readDesktopPresence({ platform: 'win32', supervised: true, fetcher: validExtra })
    expect(result).toMatchObject({ status: 'observed_recently', recentViews: 3 })
    expect(JSON.stringify(result)).not.toContain('private-url')
    const broken = async () => new Response(JSON.stringify({ ...valid, recentViews: 7 }), { status: 200 })
    expect(await presence.readDesktopPresence({ platform: 'win32', supervised: true, fetcher: broken })).toMatchObject({ status: 'unavailable' })
  })
  it('rejects unavailable responses and malformed or oversized payloads', async () => {
    const responses = [
      () => new Response('unavailable', { status: 503 }),
      () => new Response(null, { status: 200 }),
      () => new Response('x'.repeat(4097)),
      () => new Response('bad JSON'),
      () => new Response(JSON.stringify(null)),
      () => new Response(JSON.stringify([])),
    ]
    for (const response of responses) {
      expect(await presence.readDesktopPresence({ platform:'win32', supervised:true, fetcher:async()=>response() }))
        .toMatchObject({ status:'unavailable' })
    }
    expect(await presence.readDesktopPresence({ platform:'win32', supervised:true, fetcher:async()=>{ throw Error('offline') } }))
      .toMatchObject({ status:'unavailable' })
  })
  it('rejects every inconsistent or invalid field independently', async () => {
    const patches = [
      { schema:'wrong' }, { byBrowser:null }, { recentViews:'3' }, { recentViews:129 }, { recentViews:-1 },
      { recentViews:3.5 }, { primaryViews:2, duplicateViews:1 }, { primaryViews:null }, { duplicateViews:-1 },
      { byBrowser:{ chrome:2, edge:1.5, other:0 } }, { byBrowser:{ chrome:-1, edge:1, other:0 } },
      { byBrowser:{ chrome:2, edge:1, other:'0' } }, { byBrowser:{ chrome:2, edge:2, other:0 } },
      { exactTotal:true }, { physicalWindowCount:1 }, { recentSeconds:89 },
    ]
    for (const patch of patches) {
      const fetcher=async()=>new Response(JSON.stringify({ ...valid, ...patch }))
      expect(await presence.readDesktopPresence({ platform:'win32', supervised:true, fetcher }))
        .toMatchObject({ status:'unavailable' })
    }
  })
  it('uses the actual platform and supervisor environment without external network access', async () => {
    const fetcher=vi.fn(async()=>new Response(JSON.stringify(valid)))
    vi.stubGlobal('fetch',fetcher)
    vi.stubEnv('PHOENIX_UPDATE_SUPERVISED','1')
    try {
      expect(await presence.readDesktopPresence()).toMatchObject({ status:process.platform==='win32'?'observed_recently':'unavailable' })
      expect(await presence.readDesktopPresence({ platform:'win32' })).toMatchObject({ status:'observed_recently' })
      expect(fetcher).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
  it('does not connect on an unsupported or non-supervised environment', async () => {
    let called = 0
    const fetcher = async () => { called++; return new Response('') }
    expect(await presence.readDesktopPresence({ platform: 'linux', supervised: true, fetcher })).toMatchObject({ status: 'unavailable' })
    expect(await presence.readDesktopPresence({ platform: 'win32', supervised: false, fetcher })).toMatchObject({ status: 'unavailable' })
    expect(called).toBe(0)
  })
})
