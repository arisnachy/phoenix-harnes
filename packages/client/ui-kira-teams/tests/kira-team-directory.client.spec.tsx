// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionListState } from '@phoenix-ai/dsh-client-runtime/client'
import { KiraTeamsDock, type KiraTeamsDockProps } from '../src/client/KiraTeamsDock.tsx'

afterEach(cleanup)

describe('Kira team directory', () => {
  it('opens from sidebar and shows 21 biographies without fake active work', () => {
    const state = { byId: {} } as SessionListState
    const props = {
      useList: (select: (value: SessionListState) => unknown) => select(state),
      layout: { setWorkspaceOccupant: vi.fn() },
      openChild: vi.fn(),
      refresh: vi.fn(),
      t: (key: string) => key,
    } as unknown as KiraTeamsDockProps
    const { container, getByRole } = render(<KiraTeamsDock {...props} />)
    expect(container.querySelector('[data-kira-team-directory]')).toBeNull()
    act(() => { window.dispatchEvent(new Event('phoenix:toggle-team-directory')) })
    expect(container.querySelectorAll('[data-kira-team-directory] [data-selected]')).toHaveLength(21)
    expect(container.textContent).toContain('Equipo de Kira')
    fireEvent.click(getByRole('button', { name: /Vega:/u }))
    expect(container.querySelector('[data-team-profile="vega"]')?.textContent).toContain('interfaces')
    fireEvent.click(getByRole('button', { name: 'Cerrar equipo' }))
    expect(container.querySelector('[data-kira-team-directory]')).toBeNull()
  })

  it('switches teams, selects a character and keeps gesture previews replayable', () => {
    const session = 'living-team-directory-test'
    const key = 'phoenix.team.avatar-style.v2:' + session
    window.localStorage.removeItem(key)
    vi.useFakeTimers()
    try {
      const state = { byId: {}, current: session } as unknown as SessionListState
      const props = {
        useList: (select: (value: SessionListState) => unknown) => select(state),
        layout: { setWorkspaceOccupant: vi.fn() },
        openChild: vi.fn(),
        refresh: vi.fn(),
        t: (key: string) => key,
      } as unknown as KiraTeamsDockProps
      const { container, getByRole } = render(<KiraTeamsDock {...props} />)
      act(() => { window.dispatchEvent(new Event('phoenix:toggle-team-directory')) })
      fireEvent.click(getByRole('button', { name: 'Finix Team' }))
      expect(getByRole('button', { name: 'Finix Team' }).getAttribute('aria-pressed')).toBe('true')
      const portraits = Array.from(container.querySelectorAll('[data-friend] image'))
      expect(portraits).toHaveLength(6)
      expect(new Set(portraits.map(image => image.parentElement?.getAttribute('viewBox'))).size).toBe(6)
      for (const portrait of portraits) {
        expect(portrait.getAttribute('href')).toBe('/assets/kira-agents/finix-team.png')
      }
      const nubi = getByRole('button', { name: 'Nubi: Razonamiento' })
      fireEvent.click(nubi)
      expect(nubi.getAttribute('aria-pressed')).toBe('true')
      const gesture = getByRole('combobox', { name: 'Gesto del personaje' }) as HTMLSelectElement
      fireEvent.change(gesture, { target: { value: 'think' } })
      expect(container.querySelector('[data-friend="nubi"]')?.getAttribute('data-gesture')).toBe('think')
      expect(container.querySelectorAll('[data-gesture="think"]')).toHaveLength(1)
      act(() => { vi.advanceTimersByTime(4000) })
      expect(container.querySelector('[data-friend="nubi"]')?.getAttribute('data-gesture')).toBe('idle')
      expect(gesture.value).toBe('think')
      fireEvent.click(getByRole('button', { name: 'Repetir gesto' }))
      expect(container.querySelector('[data-friend="nubi"]')?.getAttribute('data-gesture')).toBe('think')
      fireEvent.click(getByRole('button', { name: 'Kira Team' }))
      expect(getByRole('button', { name: 'Kira Team' }).getAttribute('aria-pressed')).toBe('true')
      expect(container.querySelector('[data-friend="nubi"]')).toBeNull()
    } finally {
      cleanup()
      vi.useRealTimers()
      window.localStorage.removeItem(key)
    }
  })
})

describe('Kira Team Comic directory', () => {
  it('shows every bundled portrait immediately with no import form or duplicate profiles', () => {
    const key = 'phoenix.team.avatar-style.default.v1'
    const previous = window.localStorage.getItem(key)
    window.localStorage.setItem(key, 'kira')
    try {
      const state = { byId: {} } as SessionListState
      const props = {
        useList: (select: (value: SessionListState) => unknown) => select(state),
        layout: { setWorkspaceOccupant: vi.fn() },
        openChild: vi.fn(),
        refresh: vi.fn(),
        t: (key: string) => key,
      } as unknown as KiraTeamsDockProps
      const { container, getByRole } = render(<KiraTeamsDock {...props} />)
      act(() => { window.dispatchEvent(new Event('phoenix:toggle-team-directory')) })
      fireEvent.click(getByRole('button', { name: 'Kira Team Comic' }))
      const gallery = container.querySelector('[data-kira-comic-gallery]')
      const portraits = Array.from(gallery?.querySelectorAll('img') ?? [])
      expect(portraits).toHaveLength(21)
      expect(gallery?.querySelector('[data-avatar]')?.getAttribute('data-avatar')).toBe('kira')
      expect(new Set(portraits.map(img => img.getAttribute('src'))).size).toBe(21)
      expect(portraits.every(img => img.getAttribute('src')?.startsWith('data:image/svg+xml'))).toBe(true)
      expect(container.querySelector('[data-team-profile]')).toBeNull()
      expect(container.querySelector('input[type="file"]')).toBeNull()
      expect(gallery?.textContent).toBe('')
      expect(window.localStorage.getItem(key)).toBe('comic')
      fireEvent.click(getByRole('button', { name: 'Kira Team Aurora' }))
      const auroraGallery = container.querySelector('[data-kira-aurora-gallery]')
      const auroraImages = Array.from(auroraGallery?.querySelectorAll('img') ?? [])
      expect(auroraImages).toHaveLength(21)
      expect(new Set(auroraImages.map(img => img.getAttribute('src'))).size).toBe(21)
      expect(auroraImages.every(img => img.getAttribute('src')?.startsWith('data:image/webp;base64,'))).toBe(true)
      expect(auroraGallery?.querySelector('[data-avatar="kira"]')?.getAttribute('data-avatar-style')).toBe('aurora')
      expect(window.localStorage.getItem(key)).toBe('aurora')
      expect(container.querySelector('[data-kira-comic-gallery]')).toBeNull()
      expect(auroraGallery?.textContent).toBe('')
      fireEvent.click(getByRole('button', { name: 'Kira Team' }))
      expect(container.querySelector('[data-kira-comic-gallery]')).toBeNull()
      expect(container.querySelector('[data-team-profile="kira"]')).not.toBeNull()
    } finally {
      cleanup()
      if (previous === null) window.localStorage.removeItem(key)
      else window.localStorage.setItem(key, previous)
    }
  })
})
