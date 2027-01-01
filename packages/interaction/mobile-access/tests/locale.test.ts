import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobileLocaleField } from '../src/locale.ts'
test('mobile locale is allowlisted, optional for legacy hosts, and follows live settings', () => {
  assert.deepEqual(mobileLocaleField(), {})
  let value: unknown
  const read = () => value
  assert.deepEqual(mobileLocaleField(read), { localePreference: null })
  for (const language of ['es', 'en', 'zh']) {
    value = language
    assert.deepEqual(mobileLocaleField(read), { localePreference: language })
  }
  for (const invalid of ['fr', 'ES', { preference: 'es', secret: 'not public' }, 2]) {
    value = invalid
    assert.deepEqual(mobileLocaleField(read), { localePreference: null })
  }
})
