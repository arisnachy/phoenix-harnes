// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FinixSummaryDisclosure } from '../src/client/chat/FinixSummaryDisclosure.tsx'

afterEach(cleanup)

describe('public Finix reasoning section', () => {
  it('shows the real localized heading and reveals only its matching paragraph', () => {
    const { getByRole, queryByText, getByText, rerender } = render(
      <FinixSummaryDisclosure section={{ title: 'Comparando dos fuentes', paragraph: 'Revisa por que los recuentos no coinciden.' }} />,
    )
    const row = getByRole('button', { name: 'Comparando dos fuentes' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(queryByText('Revisa por que los recuentos no coinciden.')).toBeNull()
    fireEvent.click(row)
    expect(getByText('Revisa por que los recuentos no coinciden.')).toBeTruthy()
    rerender(<FinixSummaryDisclosure section={{ title: 'Checking definitions', paragraph: 'The two sources count different events.' }} />)
    expect(getByRole('button', { name: 'Checking definitions' })).toBeTruthy()
    expect(queryByText('Revisa por que los recuentos no coinciden.')).toBeNull()
  })
})
