// @vitest-environment jsdom
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SettingsScope, SettingsScopeSnapshot } from '@phoenix-ai/dsh-client-runtime/client'
import { UserProfileRow, type UserProfileRowProps } from '../src/client/UserProfileRow.tsx'
import { UserProfileForm } from '../src/client/profile-controller.ts'
import type {} from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import type { UserProfileSettings } from '../src/client/types.ts'

vi.mock('../src/client/UserAvatar.tsx', () => ({ AvatarPanel: () => null }))
const { deleteAvatar } = vi.hoisted(() => ({ deleteAvatar: vi.fn<() => Promise<void>>() }))
vi.mock('../src/client/avatar-store.ts', () => ({ deleteAvatar }))

const profile: UserProfileSettings = {
  assistantName: 'KIRA', assistantGender: 'neutral', preferredName: 'Ada', professionalTitle: 'Dr.',
  consent: { preferredName: true, professionalTitle: false, profession: false, dateOfBirth: false,
    gender: false, pronouns: false, tone: false, family: false, moments: false },
}

const teardown = new Set<() => void>()
afterEach(() => {
  cleanup()
  for (const dispose of teardown) dispose()
  teardown.clear()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

function view(options: {
  writable?: boolean
  unavailable?: boolean
  reset?: boolean
  failUnset?: boolean
  pending?: Promise<undefined>
  profile?: UserProfileSettings
  automatic?: Pick<UserProfileSettings, 'assistantGender' | 'assistantGenderSource'>
  retainManual?: boolean
} = {}) {
  const subscribers = new Set<() => void>()
  let current: SettingsScopeSnapshot<UserProfileSettings> = {
    status: options.unavailable ? 'loading' : 'ready', writable: options.writable ?? true,
    value: options.profile ?? profile, base: undefined, user: undefined, revision: undefined, mode: 'host',
  }
  const scope: SettingsScope<UserProfileSettings> = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      subscribers.add(listener)
      return () => { subscribers.delete(listener) }
    },
    set: vi.fn(async (key, value) => {
      if (value === undefined) throw new Error('The Host does not accept undefined setting values')
      if (current.value === undefined) throw new Error('Missing profile')
      current = { ...current, value: { ...current.value, [key]: value } }
      for (const listener of subscribers) listener()
    }),
    unset: vi.fn(async (key) => {
      if (options.reset) {
        if (key !== 'preferredName') return
        await options.pending
        if (options.failUnset) throw new Error('Host refused the profile deletion')
        current = { ...current, value: undefined }
      } else if (current.value !== undefined) {
        const value = { ...current.value }
        if (key === 'assistantGender' || key === 'assistantGenderSource') {
          if (options.retainManual) return
          if (key === 'assistantGenderSource') delete value.assistantGenderSource
          if (key === 'assistantGender' && options.automatic !== undefined) Object.assign(value, options.automatic)
        } else Reflect.deleteProperty(value, key)
        current = { ...current, value }
      }
      for (const listener of subscribers) listener()
    }),
  }
  const form = new UserProfileForm(scope)
  teardown.add(() => { form.dispose() })
  const rows = form.inject()
  const props = {
    ...rows,
    close: () => {},
    t: key => Object.hasOwn(en, key) ? en[key as keyof typeof en] : key,
    useSessions: () => { throw new Error('Unexpected sessions use in Profile') },
    useWorkspaces: () => { throw new Error('Unexpected workspaces use in Profile') },
    useUserProfile: select => select(useSyncExternalStore(form.store.subscribe, form.store.getSnapshot)),
    transformAvatar: async blob => blob,
  } satisfies UserProfileRowProps
  return { ...render(<UserProfileRow {...props} />), scope, form, props }
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>('button', { name })
}

describe('Profile settings row', () => {
  it('hides a loading profile and prevents editing a read-only profile', () => {
    const loading = view({ unavailable: true })
    expect(loading.container.firstChild).toBeNull()
    view({ writable: false })
    expect(screen.getByText(en.readOnly)).toBeDefined()
    expect(button(en.clear).disabled).toBe(true)
    expect(button(en.save).disabled).toBe(true)
  })

  it('marks an invalid persisted birth date and prevents saving it', () => {
    const { form } = view({ profile: { ...profile, dateOfBirth: 'invalid' } })
    expect(form.store.getSnapshot().dateOfBirth.invalid).toBe(true)
    expect(button(en.save).disabled).toBe(true)
  })

  it('uses the selected address only if its value and consent both exist', () => {
    view()
    const select = screen.getByLabelText(en.addressingMode, { exact: true })
    const choose = (value: string) => { fireEvent.change(select, { target: { value } }) }
    const check = (name: string) => { fireEvent.click(screen.getByRole('checkbox', { name })) }
    const write = (name: string, value: string) => {
      fireEvent.change(screen.getByLabelText(name, { exact: true, selector: 'input:not([type=checkbox]), select, textarea' }), { target: { value } })
    }
    expect(screen.getByText(en.addressStatusAutoReady)).toBeDefined()
    choose('none')
    expect(screen.getByText(en.addressStatusDisabled)).toBeDefined()
    choose('name')
    expect(screen.getByText(en.addressStatusNameReady)).toBeDefined()
    write(en.preferredName, '  ')
    expect(screen.getByText(en.addressStatusNameMissing)).toBeDefined()
    choose('automatic')
    expect(screen.getByText(en.addressStatusAutoMissing)).toBeDefined()
    choose('title')
    expect(screen.getByText(en.addressStatusTitleMissing)).toBeDefined()
    check(en.consentProfessionalTitle)
    expect(screen.getByText(en.addressStatusTitleReady)).toBeDefined()
    choose('automatic')
    expect(screen.getByText(en.addressStatusAutoReady)).toBeDefined()
    check(en.consentName)
    write(en.preferredName, 'Ada')
    choose('name')
    expect(screen.getByText(en.addressStatusNameMissing)).toBeDefined()
    fireEvent.click(button(en.discard))
    expect(screen.getByText(en.addressStatusAutoReady)).toBeDefined()
    expect(screen.queryByText(en.unsaved)).toBeNull()
  })

  it('saves valid staged settings, but not malformed dates or family entries', async () => {
    const { scope } = view({ profile: { ...profile, assistantGenderSource: 'inferred' } })
    const write = (name: string, value: string) => {
      fireEvent.change(screen.getByLabelText(name, { exact: true, selector: 'input:not([type=checkbox]), select, textarea' }), { target: { value } })
    }
    expect(screen.getByText(en.assistantGenderInferred)).toBeDefined()
    write(en.assistantGender, 'masculine')
    expect(screen.getByText(en.assistantGenderManual)).toBeDefined()
    fireEvent.click(button(en.assistantGenderUseAutomatic))
    expect(screen.getByText(en.assistantGenderAutomatic)).toBeDefined()
    write(en.assistantGender, 'neutral')
    write(en.assistantName, 'Phoenix')
    write(en.profession, 'Researcher')
    fireEvent.click(screen.getByRole('checkbox', { name: en.consentProfession }))
    write(en.professionalTitle, 'Prof.')
    write(en.dateOfBirth, '1990-05-01')
    write(en.gender, 'neutral')
    write(en.pronouns, 'they')
    write(en.tone, 'brief')
    write(en.family, '| Bea')
    expect(screen.getByText(en.invalid)).toBeDefined()
    expect(button(en.save).disabled).toBe(true)
    write(en.family, 'sibling | Bea')
    write(en.countryCode, 'd')
    expect(button(en.save).disabled).toBe(true)
    write(en.countryCode, 'do')
    expect(screen.getByLabelText<HTMLInputElement>(en.countryCode, { exact: true }).value).toBe('DO')
    write(en.momentsZone, 'Invalid/Zone')
    expect(button(en.save).disabled).toBe(true)
    write(en.momentsZone, 'UTC')
    write(en.specialDates, '13-31 | invalid')
    expect(button(en.save).disabled).toBe(true)
    write(en.specialDates, '12-31 | New Year')
    const occasions = screen.getAllByRole<HTMLInputElement>('checkbox', { name: en.consentMoments })
    fireEvent.click(occasions[0]!)
    expect(occasions[1]?.checked).toBe(true)
    fireEvent.click(occasions[1]!)
    expect(occasions[0]?.checked).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: en.consentAge }))
    expect(scope.set).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(scope.set).toHaveBeenCalledWith('assistantName', 'Phoenix')
    expect(scope.set).toHaveBeenCalledWith('countryCode', 'DO')
    expect(scope.set).toHaveBeenCalledWith('momentsTimeZone', 'UTC')
    expect(scope.set).toHaveBeenCalledWith('consent', expect.objectContaining({ profession: true, dateOfBirth: true, moments: false }))
    expect(screen.getByText('✓ ' + en.saved)).toBeDefined()
  })

  it.each([undefined, 'inferred'] as const)('accepts the Host’s %s gender after saving automatic mode', async (source) => {
    const automatic = { assistantGender: 'feminine', ...(source === undefined ? {} : { assistantGenderSource: source }) } as const
    const { scope } = view({ profile: { ...profile, assistantGenderSource: 'manual' }, automatic })
    const gender = screen.getByLabelText<HTMLSelectElement>(en.assistantGender, { exact: true })
    fireEvent.change(gender, { target: { value: 'masculine' } })
    fireEvent.click(button(en.assistantGenderUseAutomatic))
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(scope.unset).toHaveBeenCalledWith('assistantGender')
    expect(scope.unset).toHaveBeenCalledWith('assistantGenderSource')
    expect(scope.set).not.toHaveBeenCalledWith('assistantGender', expect.anything())
    expect(gender.value).toBe('feminine')
    expect(screen.getByText('✓ ' + en.saved)).toBeDefined()
    expect(screen.getByText(source === 'inferred' ? en.assistantGenderInferred : en.assistantGenderAutomatic)).toBeDefined()
  })

  it('does not report success when the Host still has a manual override', async () => {
    view({ profile: { ...profile, assistantGenderSource: 'manual' }, retainManual: true })
    fireEvent.click(button(en.assistantGenderUseAutomatic))
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(screen.getByText(en.saveFailed)).toBeDefined()
    expect(screen.queryByText('✓ ' + en.saved)).toBeNull()
  })

  it('only offers desktop logout with a bridge and never calls it during rendering', () => {
    const app: { logout?: () => void } = { logout: vi.fn() }
    vi.stubGlobal('phoenixDesktop', { app })
    const { props, form } = view()
    const logout = app.logout
    expect(logout).not.toHaveBeenCalled()
    fireEvent.click(button(en.desktopLogout))
    expect(logout).toHaveBeenCalledTimes(1)
    delete app.logout
    fireEvent.click(button(en.desktopLogout))
    const browserWindow = window
    try {
      vi.stubGlobal('window', undefined)
      expect(UserProfileRow({ ...props, useUserProfile: select => select(form.store.getSnapshot()) })).not.toBeNull()
    } finally {
      vi.stubGlobal('window', browserWindow)
    }
  })

  it('preserves the avatar when the Host refuses to delete the profile', async () => {
    deleteAvatar.mockResolvedValue(undefined)
    view({ reset: true, failUnset: true })
    await act(async () => { fireEvent.click(button(en.clear)) })
    expect(screen.getByText(en.saveFailed)).toBeDefined()
    expect(deleteAvatar).not.toHaveBeenCalled()
    expect(screen.getByLabelText<HTMLInputElement>(en.preferredName, { exact: true, selector: 'input:not([type=checkbox])' }).value).toBe('Ada')
  })

  it('waits for Host deletion and clears the visible draft and local avatar', async () => {
    const pending = Promise.withResolvers<undefined>()
    deleteAvatar.mockResolvedValue(undefined)
    view({ reset: true, pending: pending.promise })
    fireEvent.click(button(en.clear))
    expect(button(en.clear).disabled).toBe(true)
    expect(deleteAvatar).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(undefined) })
    expect(deleteAvatar).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText<HTMLInputElement>(en.preferredName, { exact: true, selector: 'input:not([type=checkbox])' }).value).toBe('')
    expect(button(en.clear).disabled).toBe(false)
  })

  it('shows failure if local avatar deletion fails and allows retry', async () => {
    deleteAvatar.mockRejectedValueOnce(new Error('Local avatar storage failed')).mockResolvedValueOnce(undefined)
    view({ reset: true })
    await act(async () => { fireEvent.click(button(en.clear)) })
    expect(screen.getByText(en.saveFailed)).toBeDefined()
    expect(button(en.clear).disabled).toBe(false)
    await act(async () => { fireEvent.click(button(en.clear)) })
    expect(deleteAvatar).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(en.saveFailed)).toBeNull()
  })
})
