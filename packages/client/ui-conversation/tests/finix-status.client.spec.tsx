// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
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
