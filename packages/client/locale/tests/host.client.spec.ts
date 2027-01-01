import { Context } from '@phoenix-ai/cordis'
import { describe, expect, it } from 'vitest'
import { SettingsProvider, settingsNamespace, type SettingsNamespace } from '@phoenix-ai/dsh-settings'
import {
  LOCALE_SETTINGS_NAMESPACE, apply, readLocalePreference,
} from '@phoenix-ai/dsh-client-locale'

class MemorySettings extends SettingsProvider {
  readonly writable = true
  protected load(): Promise<Record<string, unknown>> { return Promise.resolve({}) }
  protected persist(_ns: SettingsNamespace, _section: Record<string, unknown>): Promise<void> {
    return Promise.resolve()
  }
}

describe('locale host', () => {
  it('registers an optional explicit locale preference with the Host settings lifecycle', async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySettings).await()
    const fiber = ctx.plugin({ apply })
    await fiber.await()
    const ns = settingsNamespace(LOCALE_SETTINGS_NAMESPACE)
    expect(ctx.settings.get(ns)).toEqual({})
    expect(readLocalePreference(ctx)).toBeUndefined()
    await ctx.settings.update(ns, { preference: 'en' })
    expect(ctx.settings.get(ns)).toEqual({ preference: 'en' })
    expect(readLocalePreference(ctx)).toBe('en')
    await ctx.settings.update(ns, { preference: 'es' })
    expect(readLocalePreference(ctx)).toBe('es')
    await ctx.settings.update(ns, { preference: 'zh' })
    expect(readLocalePreference(ctx)).toBe('zh')
    await expect(ctx.settings.update(ns, { preference: 'fr' })).rejects.toThrow()
    await fiber.dispose()
    expect(ctx.settings.describe().map(row => row.ns)).not.toContain(ns)
  })
})
