/** Public presentation metadata only. Do not include settings or conversation content. */
export function mobileLocaleField(readLocale?: () => unknown): { localePreference: 'es' | 'en' | 'zh' | null } | Record<string, never> {
  if (!readLocale) return {}
  const locale = readLocale()
  return { localePreference: locale === 'es' || locale === 'en' || locale === 'zh' ? locale : null }
}
