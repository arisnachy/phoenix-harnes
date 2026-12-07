// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { SettingsScope, SettingsScopeSnapshot } from '@phoenix-ai/dsh-client-runtime/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MomentsAmbient } from '../src/client/MomentsAmbient.tsx'
import type { UserProfileSettings } from '../src/client/types.ts'

const profile: UserProfileSettings = {
  assistantName: 'KIRA', assistantGender: 'neutral',
  consent: {
    dateOfBirth: false, family: false, gender: false, moments: true, preferredName: false,
    profession: false, professionalTitle: false, pronouns: false, tone: false,
  },
}

function settings(initial: UserProfileSettings | undefined) {
  const watchers = new Set<() => void>()
  let snapshot: SettingsScopeSnapshot<UserProfileSettings> = {
    status: initial === undefined ? 'loading' : 'ready',
    value: initial, base: undefined, user: undefined, revision: undefined, writable: true, mode: 'host',
  }
  const scope: SettingsScope<UserProfileSettings> = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      watchers.add(listener)
      return () => { watchers.delete(listener) }
    },
    set: vi.fn(async () => {}),
    unset: vi.fn(async () => {}),
  }
  return {
    scope,
    update(value: UserProfileSettings) {
      snapshot = { ...snapshot, status: 'ready', value }
      for (const watcher of watchers) watcher()
    },
  }
}

function today(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(iso))
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Moments ambient', () => {
  it('requests the selected time zone’s year across New Year without exposing profile data', async () => {
    const clock = new Date('2027-01-01T00:30:00.000Z')
    const hostYear = clock.getFullYear()
    const momentsTimeZone = hostYear === 2027 ? 'America/Santo_Domingo' : 'Asia/Tokyo'
    const expectedYear = hostYear === 2027 ? 2026 : 2027
    today(clock.toISOString())
    const fetcher = vi.fn<typeof fetch>(async () => Response.json([]))
    vi.stubGlobal('fetch', fetcher)
    const current = settings({ ...profile, countryCode: 'DO', momentsTimeZone, dateOfBirth: '1990-06-10' })
    render(<MomentsAmbient scope={current.scope} />)
    const label = expectedYear === 2026 ? 'Fin de año' : 'Año Nuevo'
    expect(screen.getByLabelText(label).getAttribute('data-phoenix-moment')).toBe('cultural')
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      `https://date.nager.at/api/v3/PublicHolidays/${expectedYear}/DO`,
      { signal: expect.any(AbortSignal) },
    )
    await act(async () => {})
  })

  it('does not fetch before consent and never renders a birthday without separate permission', async () => {
    today('2027-06-10T12:00:00.000Z')
    const fetcher = vi.fn<typeof fetch>(async () => Response.json([]))
    vi.stubGlobal('fetch', fetcher)
    const current = settings(undefined)
    const view = render(<MomentsAmbient scope={current.scope} />)
    const base = { ...profile, countryCode: 'DO', momentsTimeZone: 'UTC', dateOfBirth: '1990-06-10' }
    act(() => { current.update({ ...base, consent: { ...base.consent, moments: false } }) })
    expect(view.container.firstChild).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
    await act(async () => { current.update(base) })
    expect(view.container.firstChild).toBeNull()
    act(() => { current.update({ ...base, consent: { ...base.consent, dateOfBirth: true } }) })
    expect(screen.getByLabelText('Tu cumpleaños').getAttribute('data-phoenix-moment')).toBe('personal')
    act(() => { current.update({ ...base, consent: { ...base.consent, moments: false } }) })
    expect(view.container.firstChild).toBeNull()
  })

  it('aborts the old country lookup and ignores malformed holiday rows', async () => {
    today('2027-07-04T12:00:00.000Z')
    const previous = Promise.withResolvers<Response>()
    const fetcher = vi.fn<typeof fetch>()
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce(Response.json([
        null, 5,
        { date: 'bad-date', countryCode: 'US', name: 'Malformed' },
        { date: '2027-07-04', countryCode: 'CA', name: 'Other country' },
        { date: '2027-07-04', countryCode: 'US', name: 'X'.repeat(120) },
        { date: '2027-07-04', countryCode: 'US', localName: 'Independence Day', name: 'Public holiday' },
      ]))
    vi.stubGlobal('fetch', fetcher)
    const base = { ...profile, countryCode: 'CA', momentsTimeZone: 'UTC' }
    const current = settings(base)
    render(<MomentsAmbient scope={current.scope} />)
    act(() => { current.update({ ...base, countryCode: 'US' }) })
    const oldSignal = fetcher.mock.calls[0]?.[1]?.signal
    expect(oldSignal?.aborted).toBe(true)
    await waitFor(() => expect(screen.getByLabelText('Independence Day').getAttribute('data-phoenix-moment')).toBe('patriotic'))
    await act(async () => {
      previous.resolve(Response.json([{ date: '2027-07-04', countryCode: 'CA', name: 'Outdated' }]))
    })
    expect(screen.getByLabelText('Independence Day').getAttribute('data-phoenix-moment')).toBe('patriotic')
  })

  it.each([
    { iso: '2027-01-26T12:00:00Z', countryCode: 'DO', label: 'Natalicio de Juan Pablo Duarte', kind: 'patriotic', symbol: '🇩🇴' },
    { iso: '2027-10-31T12:00:00Z', countryCode: 'invalid', label: 'Halloween', kind: 'cultural', symbol: '🎃' },
    { iso: '2027-12-25T12:00:00Z', label: 'Navidad', kind: 'cultural', symbol: '🎄' },
  ])('renders the $label occasion without requiring holiday data', async ({ iso, countryCode, label, kind, symbol }) => {
    today(iso)
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', fetcher)
    const current = settings({ ...profile, ...(countryCode === undefined ? {} : { countryCode }) })
    await act(async () => { render(<MomentsAmbient scope={current.scope} />) })
    const decoration = screen.getByLabelText(label)
    expect(decoration.getAttribute('data-phoenix-moment')).toBe(kind)
    expect(decoration.textContent).toContain(symbol)
    expect(fetcher).toHaveBeenCalledTimes(countryCode === 'DO' ? 1 : 0)
  })

  it('keeps solemn and celebratory saved dates local and refreshes at midnight', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2027-06-10T23:59:00Z'))
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const current = settings({
      ...profile, momentsTimeZone: 'UTC',
      specialDates: [
        { date: '2004-06-10', label: 'Recuerdo familiar', solemn: true },
        { date: '2005-06-11', label: 'Aniversario' },
      ],
    })
    const view = render(<MomentsAmbient scope={current.scope} />)
    expect(screen.getByLabelText('Recuerdo familiar').getAttribute('data-phoenix-moment')).toBe('solemn')
    expect(screen.getByLabelText('Recuerdo familiar').textContent).toContain('🕯️')
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(screen.getByLabelText('Aniversario').getAttribute('data-phoenix-moment')).toBe('personal')
    expect(fetcher).not.toHaveBeenCalled()
    view.unmount()
  })

  it('uses the public name without a local name and handles unavailable calendars', async () => {
    today('2027-07-04T12:00:00Z')
    const pending = Promise.withResolvers<Response>()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([{ countryCode: 'US', date: '2027-07-04', name: 'Community holiday' }]))
      .mockRejectedValueOnce(new Error('not reachable'))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json({ unexpected: true }))
    vi.stubGlobal('fetch', fetcher)
    const base = { ...profile, countryCode: 'US', momentsTimeZone: 'UTC' }
    const current = settings(base)
    const view = render(<MomentsAmbient scope={current.scope} />)
    await waitFor(() => expect(screen.getByLabelText('Community holiday').getAttribute('data-phoenix-moment')).toBe('public'))
    await act(async () => { current.update({ ...base, countryCode: 'CA' }) })
    expect(view.container.firstChild).toBeNull()
    act(() => { current.update({ ...base, countryCode: 'MX' }) })
    await act(async () => {
      current.update({ ...base, countryCode: 'NZ' })
      pending.reject(new Error('cleaned up'))
    })
    expect(view.container.firstChild).toBeNull()
  })

})
