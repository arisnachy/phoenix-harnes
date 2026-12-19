/**
 * Check the string, regex, and nested forms produced by tsdown external settings.
 *
 * @param rule - The tsdown external setting to inspect.
 * @param specifier - The module specifier to match.
 * @returns Whether the setting explicitly matches the module specifier.
 */
export function matchesExternal(rule: unknown, specifier: string): boolean {
  if (Array.isArray(rule)) return rule.some(candidate => matchesExternal(candidate, specifier))
  if (typeof rule === 'string') return rule === specifier
  if (rule instanceof RegExp) {
    rule.lastIndex = 0
    return rule.test(specifier)
  }
  return false
}
