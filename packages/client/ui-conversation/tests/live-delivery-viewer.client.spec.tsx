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
const frame = (versions: HardnessArtifactChatData[]) => <div data-conversation-scroll="">
  <div data-live-studio-host=""/>
  <LiveDeliveryViewer versions={versions} running sessionId="s1" t={t}/>
  <textarea aria-label="Chat"/>
</div>
afterEach(cleanup)
it('opens one wide studio while new versions arrive, keeps the composer, and allows selecting a previous version', () => {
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

it('renders delivery as a safe formatted document and updates versions without remounting the scroll surface', () => {
  const first = version(1, '# Report\n\n**Evidence**\n\n| KPI | Value |\n|---|---|\n| Visits | 42 |\n\n![Remote](https://example.org/pixel.png)\n\n<script>unsafe()</script>')
  const { rerender } = render(frame([first]))
  const heading = screen.getByRole('heading', { name: 'Report' })
  expect(heading).toBeTruthy()
  expect(screen.getByText('Evidence').tagName).toBe('STRONG')
  expect(screen.getByRole('table')).toBeTruthy()
  expect(document.querySelector('img[src="https://example.org/pixel.png"]')).toBeNull()
  expect(document.querySelector('script')).toBeNull()
  const viewport = document.querySelector('[data-delivery-viewport]')
  expect(viewport).toBeTruthy()
  rerender(frame([first, version(2, '# Revised\n\n**New evidence**')]))
  expect(screen.getByRole('heading', { name: 'Revised' })).toBeTruthy()
  expect(document.querySelector('[data-delivery-viewport]')).toBe(viewport)
  expect(document.querySelector('[data-delivery-version="2"]')).toBeTruthy()
})

it('shows an admitted chart and keeps a pinned historical delivery when a new task publishes', () => {
  const first: HardnessArtifactChatData = {
    ...version(1, ''),
    mime: 'application/vnd.phoenix.delivery+json',
    data: { document: '# First report', visuals: [{ id: 'phoenix-visual:chart-1', title: 'Visits',
      data: { visualType: 'chart', chartType: 'bar', xKey: 'month', series: [{ dataKey: 'value', label: 'Visits' }],
        data: [{ month: 'Jan', value: 42 }, { month: 'Feb', value: 51 }] } }] },
  }
  const next: HardnessArtifactChatData = { ...version(1, '# Second report'),
    artifactId: 'delivery-22222222-2222-4222-8222-222222222222-1', title: 'v1 Second report' }
  const third: HardnessArtifactChatData = { ...next, artifactId: next.artifactId.replace(/-1$/u, '-2'), data: '# Updated second report' }
  const { rerender } = render(frame([first, next]))
  fireEvent.change(screen.getByRole('combobox', { name: 'Entrega' }), { target: { value: '11111111-1111-4111-8111-111111111111' } })
  expect(screen.getByRole('heading', { name: 'First report' })).toBeTruthy()
  expect(document.querySelector('[data-delivery-viewport] svg')).toBeTruthy()
  rerender(frame([first, next, third]))
  expect(screen.getByRole('heading', { name: 'First report' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: es['delivery.latest'] }))
  expect(screen.getByRole('heading', { name: 'Updated second report' })).toBeTruthy()
})
