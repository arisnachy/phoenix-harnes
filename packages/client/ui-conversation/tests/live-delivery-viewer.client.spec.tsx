// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { LiveDeliveryViewer } from '../src/client/chat/LiveDeliveryViewer.tsx'
import type { HardnessArtifactChatData } from '../src/client/conversation-nodes/hardness-artifact.ts'
import { es } from '../src/client/locales.ts'

const t = ((key: keyof typeof es) => es[key]) as Parameters<typeof LiveDeliveryViewer>[0]['t']
const version = (n: number, text: string): HardnessArtifactChatData => ({
  artifactId: 'delivery-11111111-1111-4111-8111-111111111111-' + String(n),
  callId: 'call-' + String(n), title: 'v' + String(n) + ' Informe', mime: 'text/plain',
  data: text, executable: false, seq: n, time: n,
})
afterEach(cleanup)
it('opens one wide studio while new versions arrive, keeps the composer, and allows selecting a previous version', () => {
  const frame = (versions: HardnessArtifactChatData[]) => <div data-conversation-scroll="">
    <div data-live-studio-host=""/>
    <LiveDeliveryViewer versions={versions} running sessionId="s1" t={t}/>
    <textarea aria-label="Chat"/>
  </div>
  const { rerender } = render(frame([version(1, 'First result')]))
  const chat = screen.getByRole('textbox', { name: 'Chat' })
  expect(document.querySelector('[data-live-studio-host] > [data-live-studio="delivery"]')).not.toBeNull()
  expect(screen.getByText('First result')).toBeDefined()
  rerender(frame([version(1, 'First result'), version(2, 'Second result')]))
  expect(screen.getByText('Second result')).toBeDefined()
  expect(screen.getByRole('textbox', { name: 'Chat' })).toBe(chat)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } })
  expect(screen.getByText('First result')).toBeDefined()
  rerender(frame([version(1, 'First result'), version(2, 'Second result'), version(3, 'Third result')]))
  expect(screen.getByText('First result')).toBeDefined()
  expect(screen.queryByText('Third result')).toBeNull()
})
it('does not claim an occupied studio or render scripts as executable HTML', () => {
  render(<div data-conversation-scroll=""><div data-live-studio-host=""><div data-live-studio="sheet"/></div>
    <LiveDeliveryViewer versions={[version(1, '<script>unsafe()</script>')]} running sessionId="s1" t={t}/>
  </div>)
  expect(document.querySelector('[data-live-studio="delivery"]')).toBeNull()
  expect(document.querySelectorAll('script')).toHaveLength(0)
})
