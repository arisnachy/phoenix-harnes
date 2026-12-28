// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UniversalArtifactSurface } from '../src/client/chat/UniversalArtifactSurface.tsx'
import { normalizeHardnessArtifact } from '../src/client/artifact.ts'
const token='a'.repeat(48)
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('Godot real game surfaces',()=>{
  it('uses a native live frame, shows real capture status and never treats it as a playable export', async()=>{
    const url='/phoenix-games/live/'+token+'/status.json'
    vi.stubGlobal('fetch',vi.fn(async()=>({ ok:true,json:async()=>({ engine:'godot',status:'running',
      sha256:'c'.repeat(64),renderFrame:24,capturedAt:Date.now(),width:1024,height:576 }) })))
    render(<UniversalArtifactSurface artifact={normalizeHardnessArtifact({
      id:'live',title:'Game in progress',mime:'application/vnd.phoenix.game+godot-live',
      data:JSON.stringify({ url,engine:'godot' }),
    })} onStop={()=>{}}/>)
    expect((await screen.findByRole('img',{ name:'Game in progress' })).getAttribute('src')).toBe(url.replace('status.json','frame.png')+'?v='+'c'.repeat(64))
    expect(screen.getByText(/Fotograma 24/u)).toBeTruthy()
    expect(document.querySelector('iframe')).toBeNull()
  })
  it('does not poll a forged remote preview URL',async()=>{
    const fetchMock=vi.fn()
    vi.stubGlobal('fetch',fetchMock)
    render(<UniversalArtifactSurface artifact={normalizeHardnessArtifact({
      id:'bad',title:'Bad',mime:'application/vnd.phoenix.game+godot-live',
      data:JSON.stringify({ url:'https://bad.example/status.json',engine:'godot' }),
    })} onStop={()=>{}}/>)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('opens a final native export in a trusted wrapper while preserving chat sandbox',()=>{
    const url='/phoenix-games/godot/'+token+'/index.html'
    render(<UniversalArtifactSurface artifact={normalizeHardnessArtifact({
      id:'native',title:'Godot game',mime:'application/vnd.phoenix.game+godot-web',
      data:JSON.stringify({ url,engine:'godot',structureChecked:true,browserPlaybackVerified:false }),
    })} onStop={()=>{}}/>)
    expect(screen.getByRole('link',{ name:'Abrir en otra ventana' }).getAttribute('href')).toBe(url.replace('index.html','play.html'))
    expect(screen.getByTitle('Godot game').getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(screen.getByRole('button',{ name:'Pantalla completa' })).toBeTruthy()
    expect(screen.getByRole('button',{ name:'Reiniciar juego' })).toBeTruthy()
  })
})
