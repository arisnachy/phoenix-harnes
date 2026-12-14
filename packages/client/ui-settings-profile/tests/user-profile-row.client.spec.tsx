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

vi.mock('../src/client/UserAvatar.tsx', () => ({ AvatarPanel: () => null, UserAvatar: () => null }))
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
  const set = vi.fn(async (key: keyof UserProfileSettings, value: UserProfileSettings[keyof UserProfileSettings]) => {
    if (value === undefined) throw new Error('The Host does not accept undefined setting values')
    if (current.value === undefined) throw new Error('Missing profile')
    current = { ...current, value: { ...current.value, [key]: value } }
    for (const listener of subscribers) listener()
  })
  const unset = vi.fn(async (key: keyof UserProfileSettings) => {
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
  })
  const scope: SettingsScope<UserProfileSettings> = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      subscribers.add(listener)
      return () => { subscribers.delete(listener) }
    },
    set, unset,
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
    useUserProfile: select => select(useSyncExternalStore(listener => form.store.subscribe(listener), () => form.store.getSnapshot())),
    transformAvatar: async blob => blob,
  } satisfies UserProfileRowProps
  return { ...render(<UserProfileRow {...props} />), scope, form, props, set, unset }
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
    fireEvent.click(button(en.privacyTab))
    expect(button(en.clear).disabled).toBe(true)
    expect(button(en.save).disabled).toBe(true)
  })

  it('marks an invalid persisted birth date and prevents saving it', () => {
    const { form } = view({ profile: { ...profile, dateOfBirth: 'invalid' } })
    expect(form.store.getSnapshot().dateOfBirth.invalid).toBe(true)
    expect(button(en.save).disabled).toBe(true)
  })

  it('preserves legacy privacy and authorizes explicitly edited details without checkboxes', async () => {
    const { set } = view()
    expect(screen.queryByRole('checkbox', { name: en.consentName })).toBeNull()
    fireEvent.change(screen.getByLabelText(en.profession, { exact: true }), { target: { value: 'Researcher' } })
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(set).toHaveBeenCalledWith('consent', expect.objectContaining({ profession: true, professionalTitle: false }))
    fireEvent.click(button(en.privacyTab))
    fireEvent.click(button(en.useSavedProfile))
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(set).toHaveBeenCalledWith('consent', expect.objectContaining({ professionalTitle: true }))
  })

  it('preserves staged edits across tabs and validates regional fields', async () => {
    const { set } = view()
    fireEvent.change(screen.getByLabelText(en.preferredName), { target: { value: 'Ari' } })
    fireEvent.click(button(en.assistantTab))
    fireEvent.change(screen.getByLabelText(en.assistantName), { target: { value: 'Phoenix' } })
    fireEvent.click(button(en.momentsTab))
    fireEvent.change(screen.getByLabelText(en.countryCode), { target: { value: 'd' } })
    expect(button(en.save).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(en.countryCode), { target: { value: 'do' } })
    fireEvent.click(button(en.personalTab))
    expect(screen.getByLabelText<HTMLInputElement>(en.preferredName).value).toBe('Ari')
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(set).toHaveBeenCalledWith('assistantName', 'Phoenix')
    expect(set).toHaveBeenCalledWith('countryCode', 'DO')
    expect(set).toHaveBeenCalledWith('consent', expect.objectContaining({ preferredName: true, moments: true }))
  })

  it.each([undefined, 'inferred'] as const)('accepts the Host’s %s gender after saving automatic mode', async (source) => {
    const automatic = { assistantGender: 'feminine', ...(source === undefined ? {} : { assistantGenderSource: source }) } as const
    const { set, unset } = view({ profile: { ...profile, assistantGenderSource: 'manual' }, automatic })
    fireEvent.click(button(en.assistantTab))
    const gender = screen.getByLabelText<HTMLSelectElement>(en.assistantGender, { exact: true })
    fireEvent.change(gender, { target: { value: 'masculine' } })
    fireEvent.click(button(en.assistantGenderUseAutomatic))
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(unset).toHaveBeenCalledWith('assistantGender')
    expect(unset).toHaveBeenCalledWith('assistantGenderSource')
    expect(set).not.toHaveBeenCalledWith('assistantGender', expect.anything())
    expect(gender.value).toBe('feminine')
    expect(screen.getByText('✓ ' + en.saved)).toBeDefined()
    expect(screen.getByText(source === 'inferred' ? en.assistantGenderInferred : en.assistantGenderAutomatic)).toBeDefined()
  })

  it('does not report success when the Host still has a manual override', async () => {
    view({ profile: { ...profile, assistantGenderSource: 'manual' }, retainManual: true })
    fireEvent.click(button(en.assistantTab))
    fireEvent.click(button(en.assistantGenderUseAutomatic))
    await act(async () => { fireEvent.click(button(en.save)) })
    expect(screen.getByText(en.saveFailed)).toBeDefined()
    expect(screen.queryByText('✓ ' + en.saved)).toBeNull()
  })

  it('only offers desktop logout with a bridge and never calls it during rendering', () => {
    const app: { logout?: () => void } = { logout: vi.fn() }
    vi.stubGlobal('phoenixDesktop', { app })
    view()
    fireEvent.click(button(en.privacyTab))
    const logout = app.logout
    expect(logout).not.toHaveBeenCalled()
    fireEvent.click(button(en.desktopLogout))
    expect(logout).toHaveBeenCalledTimes(1)
    delete app.logout
    fireEvent.click(button(en.desktopLogout))
    expect(logout).toHaveBeenCalledTimes(1)
  })

  it('preserves the avatar when the Host refuses to delete the profile', async () => {
    deleteAvatar.mockResolvedValue(undefined)
    view({ reset: true, failUnset: true })
    fireEvent.click(button(en.privacyTab))
    fireEvent.click(button(en.clear))
    await act(async () => { fireEvent.click(button(en.confirm)) })
    expect(screen.getByText(en.saveFailed)).toBeDefined()
    expect(deleteAvatar).not.toHaveBeenCalled()
    fireEvent.click(button(en.personalTab))
    expect(screen.getByLabelText<HTMLInputElement>(en.preferredName, { exact: true, selector: 'input:not([type=checkbox])' }).value).toBe('Ada')
  })

  it('waits for Host deletion and clears the visible draft and local avatar', async () => {
    const pending = Promise.withResolvers<undefined>()
    deleteAvatar.mockResolvedValue(undefined)
    view({ reset: true, pending: pending.promise })
    fireEvent.click(button(en.privacyTab))
    fireEvent.click(button(en.clear))
    fireEvent.click(button(en.confirm))
    expect(button(en.clear).disabled).toBe(true)
    expect(deleteAvatar).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(undefined) })
    expect(deleteAvatar).toHaveBeenCalledTimes(1)
    expect(button(en.clear).disabled).toBe(false)
    fireEvent.click(button(en.personalTab))
    expect(screen.getByLabelText<HTMLInputElement>(en.preferredName, { exact: true, selector: 'input:not([type=checkbox])' }).value).toBe('')
  })

  it('shows failure if local avatar deletion fails and allows retry', async () => {
    deleteAvatar.mockRejectedValueOnce(new Error('Local avatar storage failed')).mockResolvedValueOnce(undefined)
    view({ reset: true })
    fireEvent.click(button(en.privacyTab))
    fireEvent.click(button(en.clear))
    await act(async () => { fireEvent.click(button(en.confirm)) })
    expect(screen.getByText(en.saveFailed)).toBeDefined()
    expect(button(en.clear).disabled).toBe(false)
    fireEvent.click(button(en.privacyTab))
    fireEvent.click(button(en.clear))
    await act(async () => { fireEvent.click(button(en.confirm)) })
    expect(deleteAvatar).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(en.saveFailed)).toBeNull()
  })
})
