/** Host registration for the browser locale preference. */

import type { Context } from '@phoenix-ai/cordis'
import { settingsNamespace } from '@phoenix-ai/dsh-settings'
import { LOCALE_SETTINGS_NAMESPACE, LOCALE_IDS, LocaleSettingsSchema, type LocaleId, type LocaleSettings } from './locale-settings.ts'

export {
  LOCALE_IDS, LOCALE_PREFERENCE_FIELD, LOCALE_SETTINGS_NAMESPACE,
  type LocaleId, type LocaleSettings,
} from './locale-settings.ts'

/**
 * Register the durable locale section when a settings provider exists.
 * @param ctx - Host context whose optional settings service owns the section.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.settings.register(
      settingsNamespace(LOCALE_SETTINGS_NAMESPACE),
      LocaleSettingsSchema,
    )
  })
}

/** Only the explicitly configured public locale; undefined delegates to the device. */
export function readLocalePreference(ctx: Context): LocaleId | undefined {
  const value = (ctx.get('settings')?.get(settingsNamespace(LOCALE_SETTINGS_NAMESPACE)) as LocaleSettings | undefined)?.preference
  return value !== undefined && LOCALE_IDS.includes(value) ? value : undefined
}
