// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LivingMascot } from '../src/client/chat/LivingMascot.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('rotates during preparation and retains the sequence across cognitive phases', () => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { container, rerender } = render(<LivingMascot pose="ready" />)
  const mascot = (): SVGSVGElement | null => container.querySelector('svg[data-mascot-pose]')
  expect(mascot()?.getAttribute('data-mascot-pose')).toBe('ready')
  act(() => { vi.advanceTimersByTime(3500) })
  expect(mascot()?.getAttribute('data-thinking-gesture')).toBe('glance')
  rerender(<LivingMascot pose="thinking" />)
  expect(mascot()?.getAttribute('data-thinking-gesture')).toBe('glance')
  rerender(<LivingMascot pose="verify" />)
  expect(mascot()?.getAttribute('data-thinking-gesture')).toBe('glance')
  expect(mascot()?.getAttribute('data-observed-pose')).toBe('verify')
  act(() => { vi.advanceTimersByTime(5500) })
  expect(mascot()?.getAttribute('data-thinking-gesture')).toBe('chin')
  rerender(<LivingMascot pose="code" />)
  expect(mascot()?.getAttribute('data-mascot-pose')).toBe('code')
  expect(mascot()?.hasAttribute('data-thinking-gesture')).toBe(false)
  act(() => { vi.advanceTimersByTime(8000) })
  expect(mascot()?.hasAttribute('data-thinking-gesture')).toBe(false)
  rerender(<LivingMascot pose="ready" />)
  expect(mascot()?.getAttribute('data-mascot-pose')).toBe('ready')
  expect(mascot()?.hasAttribute('data-large')).toBe(false)
  expect(mascot()?.getAttribute('viewBox')).toBe('0 0 120 108')
})
