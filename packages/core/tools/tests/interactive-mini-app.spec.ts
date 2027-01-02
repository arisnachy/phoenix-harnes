import { expect, it } from 'vitest'
import { interactiveMiniAppIntent } from '../src/interactive-mini-app.ts'
import { yes, no } from './interactive-mini-app.cases.mjs'

it.each(yes)('detects functional mini-app intent: %s', (text) => {
  expect(interactiveMiniAppIntent(text)).toBe(true)
})
it.each(no)('preserves ordinary presentation routes: %s', (text) => {
  expect(interactiveMiniAppIntent(text)).toBe(false)
})
