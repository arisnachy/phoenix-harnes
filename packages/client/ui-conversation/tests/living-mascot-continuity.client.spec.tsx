// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LivingMascot, mascotPose } from '../src/client/chat/LivingMascot.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('follows the observed work without clicks and scopes paint to each character', () => {
  const { container, rerender } = render(<><LivingMascot pose="welcome" /><LivingMascot pose="browse" /></>)
  const ids = Array.from(container.querySelectorAll('radialGradient'), gradient => gradient.id)
  expect(ids.length).toBeGreaterThan(10)
  expect(new Set(ids).size).toBe(ids.length)
  expect(container.querySelector('[data-finix-motion="twirl"]')).not.toBeNull()
  expect(container.querySelector('[data-finix-motion="scan"]')).not.toBeNull()
  rerender(<LivingMascot pose="settled" />)
  expect(container.querySelector('[data-finix-motion="dance"]')).not.toBeNull()
  rerender(<LivingMascot pose="sleep" />)
  expect(container.querySelector('[data-finix-motion="rest"]')).not.toBeNull()
})

it('rotates within the active gallery and switches immediately when the observed task changes', () => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { container, rerender } = render(<LivingMascot pose="ready" />)
  const mascot = (): SVGSVGElement | null => container.querySelector('svg[data-mascot-pose]')
  expect(mascot()?.getAttribute('data-finix-gallery')).toBe('preparing')
  act(() => { vi.advanceTimersByTime(3500) })
  expect(mascot()?.getAttribute('data-finix-scene')).toBe('sort-notes')
  rerender(<LivingMascot pose="verify" />)
  expect(mascot()?.getAttribute('data-finix-gallery')).toBe('verifying')
  expect(mascot()?.getAttribute('data-finix-scene')).toBe('ponder')
  act(() => { vi.advanceTimersByTime(3500) })
  expect(mascot()?.getAttribute('data-finix-scene')).toBe('idea-board')
  rerender(<LivingMascot pose="browse" />)
  expect(container.querySelector('[data-finix-screen="screen-page"]')).not.toBeNull()
  act(() => { vi.advanceTimersByTime(3500) })
  expect(container.querySelector('[data-finix-screen="screen-tabs"]')).not.toBeNull()
  rerender(<LivingMascot pose="settled" />)
  expect(container.querySelector('[data-finix-screen]')).toBeNull()
  act(() => { vi.advanceTimersByTime(8000) })
  expect(mascot()?.getAttribute('data-finix-gallery')).toBe('idle')
  expect(mascot()?.hasAttribute('data-large')).toBe(false)
  expect(mascot()?.getAttribute('viewBox')).toBe('0 0 120 108')
})

it('never requests a favicon for a private address or a non-web gallery', () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const { rerender } = render(<LivingMascot pose="browse" observedUrl="https://router.local" />)
  expect(fetcher).not.toHaveBeenCalled()
  rerender(<LivingMascot pose="paint" observedUrl="https://github.com" />)
  expect(fetcher).not.toHaveBeenCalled()
})


it('renders the laptop for the native browser operation from the first frame', () => {
  const { container } = render(<LivingMascot pose="tools" activity="browsing" toolName="browser_open" />)
  expect(container.querySelector('[data-finix-gallery="browsing"]')).not.toBeNull()
  expect(container.querySelector('[data-finix-screen="screen-page"]')).not.toBeNull()
  expect(container.querySelector('svg[data-large]')).toBeNull()
})

it('changes welcome rituals with local time and yields to work and calendar events', () => {
  const { container, rerender } = render(<LivingMascot pose="coffee" large hour={6} />)
  const ritual = () => container.querySelector('[data-finix-ritual]')?.getAttribute('data-finix-ritual')
  expect(ritual()).toBe('coffee')
  for (const [hour, name] of [[12,'sketch'],[15,'ukulele'],[19,'storybook'],[22,'pillow'],[5,'pillow']] as const) {
    rerender(<LivingMascot pose="welcome" large hour={hour} />)
    expect(ritual()).toBe(name)
  }
  for (const pose of ['tools','celebrate','plan','respectful','ready'] as const) {
    rerender(<LivingMascot pose={pose} large hour={14} />)
    expect(ritual()).toBeUndefined()
  }
})

it('distinguishes actual modeling and training tools from ordinary chat', () => {
  const running = { phase: 'running-tools', activity: 'executing' } as const
  expect(mascotPose({ ...running, detail: 'phoenix_3d' })).toBe('hologram')
  expect(mascotPose({ ...running, detail: 'memory_teach' })).toBe('study')
  expect(mascotPose({ phase: 'thinking', activity: 'thinking', detail: 'phoenix_3d' })).toBe('thinking')
  const view = render(<LivingMascot pose="hologram" activity="executing" />)
  expect(view.container.querySelector('[data-finix-ritual="hologram"]')).toBeTruthy()
})
