import { Context } from '@phoenix-ai/cordis'
import { LocaleRuntime } from '@phoenix-ai/dsh-client-locale/client'
import { SlotRegistry, type SettingsScope } from '@phoenix-ai/dsh-client-runtime/client'
import { resolveSlotLabel } from '@phoenix-ai/dsh-client-ui-slots'
import { describe, expect, it, vi } from 'vitest'
import { apply, inject, SETTINGS_NS } from '../src/client/index.ts'
import { MomentsAmbient } from '../src/client/MomentsAmbient.tsx'
import { UserProfileRow, type UserProfileRowProps } from '../src/client/UserProfileRow.tsx'
import type { UserProfileSettings } from '../src/client/types.ts'

describe('durable Profile settings contribution', () => {
  it('binds the private profile once, translates its section, and unregisters both seats on dispose', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    const slots = ctx.get('slots') as SlotRegistry
    slots.register({
      name: 'root',
      children: { 'settings.section': { kind: 'list', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' } },
    } as never, () => null)
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)

    const unsubscribe = vi.fn()
    const scope: SettingsScope<UserProfileSettings> = {
      getSnapshot: () => ({
        status: 'ready', value: undefined, base: undefined, user: undefined,
        revision: 0, writable: true, mode: 'host',
      }),
      subscribe: () => unsubscribe,
      set: vi.fn(async () => {}),
      unset: vi.fn(async () => {}),
    }
    const bind = vi.fn(() => scope)
    const call = vi.fn(async () => ({ ok: false as const, error: { message: 'offline fixture' } }))
    ctx.provide('settingsScope', { bind } as never)
    ctx.provide('connection', { rpc: { call } } as never)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()

    try {
      expect(bind).toHaveBeenCalledExactlyOnceWith({ namespace: 'user-profile' })
      const [entry] = slots.entries('settings.section')
      const [ambient] = slots.entries('shell.overlay')
      if (entry === undefined || ambient === undefined) throw new Error('Missing Profile contribution')
      expect(entry.options).toMatchObject({ id: 'profile', order: 5 })
      expect(entry.component).toBe(UserProfileRow)
      expect(entry.locale).toBe(SETTINGS_NS)
      expect(ambient.options).toMatchObject({ id: 'phoenix-moments', order: 20 })
      expect(ambient.component).toBe(MomentsAmbient)
      expect((ambient.inject as unknown as () => unknown)()).toEqual({ scope })

      expect(resolveSlotLabel(entry.options.label)).toBe('Profile')
      locale.setLocale('es')
      expect(resolveSlotLabel(entry.options.label)).toBe('Perfil')
      locale.setLocale('zh')
      expect(resolveSlotLabel(entry.options.label)).toBe('个人资料')

      const form = (entry.inject as unknown as () => UserProfileRowProps)()
      expect(call).not.toHaveBeenCalled()
      expect(typeof form.transformAvatar).toBe('function')
      const webp = new Blob([Uint8Array.from([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80])], { type: 'image/webp' })
      await expect(form.transformAvatar?.(webp, 'comic')).rejects.toThrow('offline fixture')
      expect(call).toHaveBeenCalledExactlyOnceWith('/avatar', 'transform-comic', { image: 'UklGRgQAAABXRUJQ', style: 'comic' })
    } finally {
      await fiber.dispose()
    }
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(slots.entries('settings.section')).toHaveLength(0)
    expect(slots.entries('shell.overlay')).toHaveLength(0)
  })
})
