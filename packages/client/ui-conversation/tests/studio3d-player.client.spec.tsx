// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Studio3DGLBViewer } from '../src/client/chat/Studio3DGLBViewer.tsx'

vi.mock('@google/model-viewer', () => ({}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('selects and scrubs actual clip time independently of camera motion', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const { container } = render(<Studio3DGLBViewer modelUrl="/scene.glb" title="Orbit" />)
  const model = await waitFor(() => {
    const element = container.querySelector<HTMLElement & { animationName: string; currentTime: number; autoRotate: boolean }>('model-viewer')
    if (!element) throw new Error('Waiting for viewer')
    return element
  })
  const play = vi.fn()
  const pause = vi.fn()
  Object.assign(model, { availableAnimations: ['Orbit', 'Spin'], play, pause, duration: 4, currentTime: 0 })
  fireEvent.load(model)
  expect(model.animationName).toBe('Orbit')
  expect(play).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByLabelText('Animación'), { target: { value: 'Spin' } })
  expect(model.animationName).toBe('Spin')
  expect(play).toHaveBeenCalledTimes(2)
  const slider = screen.getByRole('slider')
  await waitFor(() => { expect(slider.getAttribute('max')).toBe('4') })
  fireEvent.change(slider, { target: { value: '2' } })
  expect(pause).toHaveBeenCalledOnce()
  expect(model.currentTime).toBe(2)
  fireEvent.click(screen.getByText('Girar cámara'))
  expect(model.autoRotate).toBe(true)
  expect(play).toHaveBeenCalledTimes(2)
})
