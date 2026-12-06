import { describe, expect, it } from 'vitest'

import { evaluateSheetCell, parseSheetCsv } from '../src/client/chat/SpreadsheetSurface.tsx'

describe('spreadsheet formula and CSV parsing', () => {
  it.each([
    ['=18 / 3 * 2 - 5 + 1', 8],
    ['=ABS(-7)', 7],
    ['=POWER(2, 3) + ROUND(1.234, 2)', 9.23],
    ['=ROUND(1)', '#ERR!'],
    ['=SUM(A0:A2)', '#REF!'],
  ])('evaluates %s without consuming the wrong operator or argument', (formula, result) => {
    expect(evaluateSheetCell([[formula]], 0, 0)).toBe(result)
  })

  it('evaluates a reversed, case-insensitive range containing blank and text cells', () => {
    expect(evaluateSheetCell([['2', '', 'note', '4', '=AVERAGE(d2:a2)']], 0, 4)).toBe(3)
  })

  it('keeps unicode, escaped quotes, embedded newlines and trailing empty CSV fields', () => {
    expect(parseSheetCsv('"🦜 ""verde""\nclaro",\r\n"ñ",', 2)).toEqual([
      ['🦜 "verde"\nclaro', ''],
      ['ñ', ''],
    ])
  })
})
