import { expect, test } from 'vitest'

import { sportsPromptNeeded } from '../src/sports-prompt.ts'

const human = (text: string) => ({
  type: 'user/message',
  data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
})

test.each([
  ['  NBA hoy  ', true],
  ['¿Quién va a ganar esta noche?', true],
  ['Configura el historial del router', false],
  [undefined, false],
])('uses the current request %s before it reaches the journal', (request, expected) => {
  expect(sportsPromptNeeded(request, undefined)).toBe(expected)
})

test('finds the latest actual human text after ignoring empty or nonhuman journal data', () => {
  const events = [
    human('Documenta el instalador'),
    {
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [
        { type: 'image' }, { type: 'text' }, { type: 'text', text: '  tenis  ' },
      ] },
    },
    { type: 'user/message', data: { source: { kind: 'user' } } },
    human('  '),
    { type: 'user/message', data: null },
    { type: 'user/message', data: {} },
    { type: 'user/message', data: { source: { kind: 'tool' }, content: [{ type: 'text', text: 'Otro tema' }] } },
    { type: 'assistant/message', data: {} },
  ]
  events.length += 1
  expect(sportsPromptNeeded(undefined, events)).toBe(true)
  expect(sportsPromptNeeded('  ', events)).toBe(true)
  expect(sportsPromptNeeded(undefined, events.slice(2))).toBe(false)
})

test('inherits sports intent only for follow-ups and stops at unrelated human turns', () => {
  expect(sportsPromptNeeded('dale', [human('Investiga fútbol')])).toBe(true)
  expect(sportsPromptNeeded('Investiga el primero', [human('¿Quién va a ganar?'), human('dale')])).toBe(true)
  expect(sportsPromptNeeded(undefined, [human('Deportes'), human('dale')])).toBe(true)
  expect(sportsPromptNeeded(undefined, [human('Deportes'), human('Otro tema'), human('dale')])).toBe(false)
  expect(sportsPromptNeeded('Arregla el actualizador', [human('NBA')])).toBe(false)
  expect(sportsPromptNeeded('dale', [human('Investiga el primero')])).toBe(false)
})

test('does not inherit a stale topic beyond the bounded recent context', () => {
  expect(sportsPromptNeeded('dale', [human('NBA'), ...Array.from({ length: 6 }, () => human('dale'))])).toBe(false)
})
