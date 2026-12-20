import { describe, expect, it } from 'vitest'
import { addDesktopCards, isDesktopPrompt } from '../src/client/chat/ToolActivityFlow.tsx'
import { isWindowCapture } from '../src/client/chat/DesktopLive.tsx'

describe('Desktop Live transcript visibility', () => {
  it('allows live video only when the user shares a single application window', () => {
    const track = (displaySurface: string | undefined): MediaStreamTrack => ({
      getSettings: () => ({ displaySurface }),
    }) as MediaStreamTrack
    expect(isWindowCapture(track('window'))).toBe(true)
    expect(isWindowCapture(track('monitor'))).toBe(false)
    expect(isWindowCapture(track('browser'))).toBe(false)
    expect(isWindowCapture(track(undefined))).toBe(false)
  })

  it('detects Paint and explicit Desktop Live without treating browser tasks as desktop', () => {
    expect(isDesktopPrompt('Abre Microsoft Paint, dibuja una casa y muéstrame Desktop Live')).toBe(true)
    expect(isDesktopPrompt('Abre el Bloc de notas y escribe hola')).toBe(true)
    expect(isDesktopPrompt('entra a paint y haz un trazo')).toBe(true)
    expect(isDesktopPrompt('entra en paint y crea una carita')).toBe(true)
    expect(isDesktopPrompt('Abre la calculadora de Windows')).toBe(true)
    expect(isDesktopPrompt('Usa Skydive en el escritorio')).toBe(true)
    expect(isDesktopPrompt('Controla Windows con Skidive')).toBe(true)
    expect(isDesktopPrompt('Usa Skydive para navegar por la web')).toBe(false)
    expect(isDesktopPrompt('Abre una página en Chrome')).toBe(false)
    expect(isDesktopPrompt('Genera un informe científico con gráficos')).toBe(false)
  })

  it('shows a native viewer only beside its own user turn', () => {
    const first = { key: 'user-1', kind: 'user', data: { content: [{ type: 'text', text: 'Abre Paint y dibuja' }] } }
    const second = { key: 'user-2', kind: 'user', data: { content: [{ type: 'text', text: 'Hola' }] } }
    const output = addDesktopCards([
      { kind: 'node', key: 'user-1' }, { kind: 'node', key: 'user-2' },
    ], [first, second])
    expect(output.map(x => x.key)).toEqual(['user-1', 'desktop:user-1', 'user-2'])
  })
})

it('shows the viewer after a real computer action even for an unnamed application', () => {
  const user = { key: 'u', kind: 'user', data: { content: [{ type: 'text', text: 'Abre mi editor' }] } }
  const root = { name: 'computer', argsRaw: JSON.stringify({ action: 'focus' }) }
  const nodes = [user, { key: 't', kind: 'tool-call', data: { root } }]
  expect(addDesktopCards([{ kind: 'node', key: 'u' }], nodes).map(x => x.key)).toEqual(['u', 'desktop:u'])
})
