// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { watchQuietTurn } from '../src/client/chat/watch-quiet-turn.ts'
import { TurnStatus } from '../src/client/chat/ToolActivityFlow.tsx'
import { es } from '../src/client/locales.ts'

afterEach(cleanup)

it('keeps the last validated public summary instead of replacing it with generic text', () => {
  const view = render(<TurnStatus startTime={Date.now() - 124000} expiresAfterMs={null}
    t={key => String(key)} progress={{ phase: 'thinking', activity: 'thinking',
      publicReasoningSummary: { title: 'Expired', paragraph: 'Stale', receivedAt: Date.now() - 25000 } }} />)
  expect(view.queryByText('Expired')).toBeNull()
  expect(view.getByText('Stale')).toBeTruthy()
  expect(view.getByRole('status').getAttribute('data-summary-stale')).toBe('true')
  expect(view.queryByText('status.awaitingResult')).toBeNull()
  const button = view.getByRole('button', { name: 'status.activityDetails' })
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(view.getByText('status.thinking')).toBeTruthy()
  fireEvent.click(button)
  expect(view.getByText('Stale')).toBeTruthy()
  expect(view.queryByText('status.awaitingResult')).toBeNull()
})

it('jumps to the last operation and focuses the draft without changing it', () => {
  const view = render(<div data-conversation-scroll="">
    <div data-chat-flow-kind="tool-activity" data-testid="ops" />
    <TurnStatus startTime={Date.now() - 5000} expiresAfterMs={null}
      t={key => String(key)} progress={{ phase: 'running-tools', activity: 'executing', operations: 1 }} />
    <div data-composer-seat=""><textarea defaultValue="pending" /></div>
  </div>)
  const scroll = vi.fn()
  view.getByTestId('ops').scrollIntoView = scroll
  fireEvent.click(view.getByRole('button', { name: 'status.activityDetails' }))
  fireEvent.click(view.getByRole('button', { name: 'status.viewActivity' }))
  expect(scroll).toHaveBeenCalledTimes(1)
  fireEvent.click(view.getByRole('button', { name: 'status.steer' }))
  expect(document.activeElement).toBe(view.getByRole('textbox'))
  expect(view.getByDisplayValue('pending')).toBeTruthy()
})

it('checks a quiet turn without retrying the work and stops on cleanup', async () => {
  vi.useFakeTimers()
  const refresh = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  const stop = watchQuietTurn(refresh)
  try {
    await vi.advanceTimersByTimeAsync(89_999)
    expect(refresh).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    vi.useRealTimers()
  }
})

it('shows a public work update in chat without requiring expansion', () => {
  const view = render(<TurnStatus startTime={Date.now() - 45000} expiresAfterMs={null}
    t={key => String(key)} progress={{ phase: 'thinking', activity: 'thinking',
      publicReasoningSummary: { title: 'Comprobación', paragraph: 'Estoy comprobando si se alcanza el máximo.', receivedAt: Date.now() } }} />)
  expect(view.getByText('Estoy comprobando si se alcanza el máximo.')).toBeTruthy()
  expect(view.getByRole('status').getAttribute('data-public-progress')).toBe('true')
})

it('never presents a generic reasoning phrase as a public summary, even after a quiet interval', () => {
  vi.useFakeTimers()
  try {
    const now=Date.now()
    const view=render(<TurnStatus startTime={now-120000} expiresAfterMs={null} t={key=>String(key)}
      progress={{ phase:'thinking',activity:'thinking',plan:'status.researchPlan',reasoningActivityAt:now }}/>)
    expect(view.queryByText('status.reasoningActive')).toBeNull()
    expect(view.getByRole('status').getAttribute('data-public-progress')).toBeNull()
    expect(view.queryByText('status.researchPlan')).toBeNull()
    view.rerender(<TurnStatus startTime={now-120000} expiresAfterMs={null} t={key=>String(key)}
      progress={{ phase:'thinking',activity:'thinking',plan:'status.researchPlan',reasoningActivityAt:now-40000 }}/>)
    expect(view.queryByText('status.awaitingResult')).toBeNull()
    expect(view.queryByText('status.reasoningActive')).toBeNull()
  } finally { vi.useRealTimers() }
})

it('shows only the measured timer and operation count while a semantic summary is unavailable', () => {
  const view = render(<TurnStatus startTime={Date.now() - 70000} expiresAfterMs={null}
    t={key => String(key)} progress={{ phase: 'thinking', activity: 'thinking', operations: 4, reasoningActivityAt: Date.now() }} />)
  expect(view.queryByText(/status.reasoningActive|status.thinking|status.awaitingResult/)).toBeNull()
  expect(view.getByText('status.operations 4')).toBeTruthy()
  expect(view.getByRole('status').getAttribute('data-public-progress')).toBeNull()
})

it('never invents an opening plan or rewrites a validated public summary', () => {
  const view = render(<TurnStatus startTime={Date.now()} expiresAfterMs={null}
    t={key => key} progress={{ phase: 'preparing', activity: 'preparing', plan: 'status.createPlan' }} />)
  expect(view.queryByText('status.createPlan')).toBeNull()
  expect(view.getByRole('status').getAttribute('title')).not.toBe('status.createPlan')
  view.rerender(<TurnStatus startTime={Date.now()} expiresAfterMs={null}
    t={key => key} progress={{ phase: 'thinking', activity: 'thinking',
      publicReasoningSummary: { title: 'Revisión', paragraph: 'Reviso la continuidad entre tomas.' } }} />)
  expect(view.getByText('Reviso la continuidad entre tomas.')).toBeTruthy()
})

it('does not impersonate a model-authored summary with prefabricated Spanish tool status', () => {
  expect(es['status.verifying']).toBe('Verificación en curso')
  expect(es['status.runningTools']).toBe('Herramientas en ejecución')
  expect(es['status.generatingImage']).toBe('Generación de imagen')
})


it('shows last authentic work alongside an actual tool, never as its current thought', () => {
  const view = render(<TurnStatus startTime={Date.now()} expiresAfterMs={null} t={key => String(key)}
    progress={{ phase: 'running-tools', activity: 'searching', operations: 2,
      publicReasoningSummary: { title: 'Fuentes', paragraph: 'Verifico las fuentes recuperadas.' }, summaryIsLast: true }} />)
  expect(view.getByText('Verifico las fuentes recuperadas.')).toBeTruthy()
  expect(view.getByText('status.lastPublicSummary:')).toBeTruthy()
  expect(view.getByRole('status').getAttribute('data-summary-stale')).toBe('true')
  expect(view.getByText(/status.searching/u)).toBeTruthy()
})
