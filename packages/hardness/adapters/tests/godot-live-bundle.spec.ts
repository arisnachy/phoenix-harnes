import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CallId } from '@phoenix-ai/dsh-llm'
import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { createPhoenixGameTool } from '../src/game-tool.ts'
import { mountGodotLiveRoute, publishGodotLive, serveGodotLiveFile } from '../src/godot-live-bundle.ts'
const roots: string[] = []
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2foAAAAASUVORK5CYII=', 'base64')
let dispose: (()=>void)|undefined
function make() {
  const root=mkdtempSync(join(tmpdir(),'godot-live-'))
  roots.push(root)
  const folder=join(root,'game','.phoenix-game-runtime')
  mkdirSync(folder,{ recursive:true })
  writeFileSync(join(folder,'latest.png'),png)
  writeFileSync(join(folder,'state.json'),JSON.stringify({ schemaVersion:1,engine:'godot',status:'running',
    capturedAt:Date.now(),width:1,height:1,bytes:png.length,sha256:createHash('sha256').update(png).digest('hex'),
    sessionId:'test-native-session',renderFrame:1,scene:'res://main.tscn' }))
  return { root,folder }
}
function mount() {
  dispose=mountGodotLiveRoute({ register:({ path })=>{expect(path).toBe('/phoenix-games/live');return ()=>{}} })
}
afterEach(()=>{dispose?.();dispose=undefined;for(const root of roots.splice(0))rmSync(root,{ recursive:true,force:true })})
describe('Godot live viewport publishing',()=>{
  it('publishes only a verified native frame from within the workspace',()=>{
    mount()
    const { root,folder }=make()
    const receipt=publishGodotLive(folder,root)
    expect(receipt.url).toMatch(/^\/phoenix-games\/live\/[a-f0-9]{48}\/status\.json$/u)
    expect(publishGodotLive(folder,root).url).toBe(receipt.url)
    expect(()=>publishGodotLive(folder,tmpdir()+'-unrelated')).toThrow()
    writeFileSync(join(folder,'latest.png'),Buffer.from('not PNG'))
    expect(()=>publishGodotLive(folder,root)).toThrow()
  })
  it('returns a real live artifact from phoenix_game without closing the user mission', async () => {
    mount()
    const { root, folder } = make()
    const conclude = vi.fn()
    const callId = CallId('native-preview-1')
    const exec: ToolRunContext = { callId, rootCallId: callId, name: 'phoenix_game',
      arguments: {}, token: Symbol('game') as never, signal: new AbortController().signal,
      agent: { session: { header: { cwd: root } } } as never,
      deferContext: () => {}, concludeTurn: conclude,
    }
    const tool = createPhoenixGameTool()
    const args = { title: 'Godot live QA', godot_live_dir: folder }
    const result = await tool.execute(args, exec) as { liveUrl: string; preflight: string }
    expect(result.preflight).toBe('godot-live-frame-only')
    expect(tool.output.presentationMeta?.(args, result as never)).toMatchObject({
      artifact: { mime: 'application/vnd.phoenix.game+godot-live', executable: false },
    })
    expect(conclude).not.toHaveBeenCalled()
  })
  it('serves status and verified PNG only, never arbitrary paths or writes',async()=>{
    mount()
    const { root,folder }=make()
    const { url }=publishGodotLive(folder,root)
    const server=createServer(serveGodotLiveFile)
    try {
      await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
      const address=server.address()
      if(!address||typeof address==='string')throw Error('no address')
      const base='http://127.0.0.1:'+address.port
      const status=await fetch(base+url)
      expect(status.status).toBe(200)
      expect(status.headers.get('cache-control')).toBe('no-store')
      expect(await status.json()).toMatchObject({ engine:'godot',status:'running',renderFrame:1 })
      const frame=await fetch(base+url.replace('status.json','frame.png'))
      expect(frame.headers.get('content-type')).toBe('image/png')
      expect(Buffer.from(await frame.arrayBuffer())).toEqual(png)
      expect((await fetch(base+url.replace('status.json','state.json'))).status).toBe(404)
      expect((await fetch(base+url,{ method:'POST' })).status).toBe(405)
      writeFileSync(join(folder,'latest.png'),Buffer.from('changed'))
      expect((await fetch(base+url.replace('status.json','frame.png'))).status).toBe(409)
    } finally {await new Promise<void>(resolve=>server.close(()=>resolve()))}
  })
})
