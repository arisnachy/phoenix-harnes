// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { watchQuietTurn } from '../src/client/chat/watch-quiet-turn.ts'
import { TurnStatus } from '../src/client/chat/ToolActivityFlow.tsx'

afterEach(cleanup)

it('keeps Finix informative when the public summary expires and shows activity on demand', () => {
  const view = render(<TurnStatus startTime={Date.now() - 124000} expiresAfterMs={null}
    t={key => String(key)} progress={{ phase: 'thinking', activity: 'thinking',
      publicReasoningSummary: { title: 'Expired', paragraph: 'Stale', receivedAt: Date.now() - 25000 } }} />)
  expect(view.queryByText('Expired')).toBeNull()
  expect(view.getByText('status.awaitingResult')).toBeTruthy()
  const button = view.getByRole('button', { name: 'status.activityDetails' })
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(view.getByText('status.thinking')).toBeTruthy()
  fireEvent.click(button)
  expect(view.getByText('status.awaitingResult')).toBeTruthy()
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

it('replaces stale inferred plans with observed live reasoning and then an honest wait', () => {
  vi.useFakeTimers()
  try {
    const now=Date.now()
    const view=render(<TurnStatus startTime={now-120000} expiresAfterMs={null} t={key=>String(key)}
      progress={{ phase:'thinking',activity:'thinking',plan:'status.researchPlan',reasoningActivityAt:now }}/>)
    expect(view.getByText('status.reasoningActive')).toBeTruthy()
    expect(view.queryByText('status.researchPlan')).toBeNull()
    view.rerender(<TurnStatus startTime={now-120000} expiresAfterMs={null} t={key=>String(key)}
      progress={{ phase:'thinking',activity:'thinking',plan:'status.researchPlan',reasoningActivityAt:now-40000 }}/>)
    expect(view.getByText('status.awaitingResult')).toBeTruthy()
    expect(view.queryByText('status.reasoningActive')).toBeNull()
  } finally { vi.useRealTimers() }
})
