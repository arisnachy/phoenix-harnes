import assert from 'node:assert/strict'
import { test } from 'node:test'
import { convertLength, lengthRangeIndex, lengthRangeValue } from '../src/numeric-ui-contract.ts'

const exact = { mode: 'exact_decimal' }
const rounded = { mode: 'rounded', digits: 2, rounding: 'half_away_from_zero' }
const contract = (outputs, inputUnit = 'm', domain) => JSON.stringify({ version: 1, kind: 'length_conversion', inputUnit,
  outputs, ...(domain === undefined ? {} : { domain }) })
const fixture = contract(['km', 'm', 'cm'].map(unit => ({ unit, display: exact })), 'm', { min: '0', max: '1000', step: '0.5' })

// Independent reviewed SI factors, not values from the mini-app or generated script.
test('preserves all terminating decimal places at representative slider values', () => {
  for (const [input, expected] of [
    ['0', ['0', '0', '0']], ['0.5', ['0.0005', '0.5', '50']],
    ['10', ['0.01', '10', '1000']], ['125', ['0.125', '125', '12500']],
    ['250', ['0.25', '250', '25000']], ['999.5', ['0.9995', '999.5', '99950']], ['1000', ['1', '1000', '100000']],
  ]) {
    const result = convertLength(fixture, input, 'en-US')
    assert.deepEqual(result.outputs.map(output => output.canonicalDisplay), expected)
    assert.equal(result.outputs.every(output => output.approximate === false), true)
    assert.equal(result.outputs.every(output => !output.text.includes('≈')), true)
  }
})

test('rounding is opt-in, visible, deterministic and preserves the exact rational value', () => {
  const c = contract([{ unit: 'km', display: rounded }])
  const output = convertLength(c, '125', 'en-US').outputs[0]
  assert.equal(output.canonicalDisplay, '0.13')
  assert.deepEqual(output.exactValue, { numerator: '1', denominator: '8' })
  assert.equal(output.approximate, true)
  assert.equal(output.roundingChanged, true)
  assert.equal(output.precisionDigits, 2)
  assert.match(output.text, /^≈\s*0\.13\s+km/u)
  assert.equal(output.text, '≈ 0.13 km (2 decimal places)')
  assert.equal(convertLength(c, '-125', 'en-US').outputs[0].canonicalDisplay, '-0.13')
  assert.equal(convertLength(c, '0.5', 'en-US').outputs[0].canonicalDisplay, '0.00')
  assert.equal(convertLength(c, '250', 'en-US').outputs[0].roundingChanged, false)
  assert.equal(convertLength(c, '250', 'en-US').outputs[0].approximate, true)
})

test('generic exact reviewed factors and nonterminating conversions are distinct', () => {
  assert.equal(convertLength(contract([{ unit: 'mm', display: exact }], 'cm'), '125', 'en-US').outputs[0].canonicalDisplay, '1250')
  assert.equal(convertLength(contract([{ unit: 'cm', display: exact }], 'in'), '1', 'en-US').outputs[0].canonicalDisplay, '2.54')
  assert.throws(() => convertLength(contract([{ unit: 'in', display: exact }]), '1', 'en-US'), /NUMERIC_UI_PRECISION_LIMIT/u)
  const approximate = convertLength(contract([{ unit: 'in', display: rounded }]), '1', 'en-US').outputs[0]
  assert.deepEqual(approximate.exactValue, { numerator: '5000', denominator: '127' })
  assert.equal(approximate.canonicalDisplay, '39.37')
  assert.equal(approximate.approximate, true)
})

test('localization affects display only, not the canonical decimal or unit', () => {
  const c = contract([{ unit: 'km', display: exact }, { unit: 'm', display: exact }])
  const en = convertLength(c, '125', 'en-US').outputs[0]
  assert.equal(en.text, '0.125 km')
  if (Intl.NumberFormat.supportedLocalesOf(['es-ES']).length === 1) {
    const es = convertLength(c, '125', 'es-ES').outputs[0]
    assert.equal(es.text, '0,125 km')
    assert.equal(es.canonicalDisplay, en.canonicalDisplay)
  }
  if (Intl.NumberFormat.supportedLocalesOf(['es-DO']).length === 1) {
    const rd = convertLength(c, '125', 'es-DO').outputs[0]
    assert.equal(rd.canonicalDisplay, '0.125')
    assert.equal(rd.text, new Intl.NumberFormat('es-DO', { maximumFractionDigits: 3 }).format(0.125) + ' km')
  }
  if (Intl.NumberFormat.supportedLocalesOf(['ar-EG']).length === 1) {
    const ar = convertLength(c, '-0.5', 'ar-EG').outputs[0]
    assert.equal(ar.canonicalDisplay, '-0.0005')
    assert.equal(ar.text, new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 4 }).format(-0.0005) + ' km')
  }
  assert.throws(() => convertLength(c, '125', 'zz-ZZ'), /NUMERIC_UI_LOCALE/u)
})

test('bounds, step, input grammar, dimension mismatch and overflow fail closed', () => {
  for (const value of ['-0.5', '1000.5', '0.25', 'NaN', 'Infinity', '1e999999', '0,5', ' 0.5', '-0', '-0.0', '01'])
    assert.throws(() => convertLength(fixture, value, 'en-US'), /NUMERIC_UI_/u, value)
  assert.throws(() => convertLength(contract([{ unit: 'kg', display: exact }]), '1', 'en-US'), /NUMERIC_UI_UNIT/u)
  assert.throws(() => convertLength(contract([{ unit: 'm', display: exact }], 's'), '1', 'en-US'), /NUMERIC_UI_UNIT/u)
  assert.throws(() => convertLength(contract([{ unit: 'mm', display: exact }]), '1000000000000', 'en-US'), /NUMERIC_UI_MAGNITUDE/u)
  assert.throws(() => convertLength(contract([{ unit: 'km', display: exact }], 'mm'), '0.0000000001', 'en-US'), /NUMERIC_UI_PRECISION_LIMIT/u)
  assert.equal(convertLength(contract([{ unit: 'km', display: exact }]), '-0.5', 'en-US').outputs[0].canonicalDisplay, '-0.0005')
})

test('rejects caller-provided oracle, unknown fields, duplicate outputs, executable or oversized contracts', () => {
  const valid = JSON.parse(fixture)
  for (const invalid of [
    { ...valid, expected: { km: '0.13' } }, { ...valid, script: 'alert(1)' },
    { ...valid, outputs: [{ unit: 'km', display: { mode: 'rounded', digits: 99, rounding: 'half_away_from_zero' } }] },
    { ...valid, outputs: [valid.outputs[0], valid.outputs[0]] },
    { ...valid, domain: { min: '0', max: '1', step: '0' } },
    { ...valid, domain: { min: '2', max: '1', step: '0.5' } },
  ]) assert.throws(() => convertLength(JSON.stringify(invalid), '0.5', 'en-US'), /NUMERIC_UI_/u)
  assert.throws(() => convertLength('{"__proto__":{},"version":1}', '1', 'en-US'), /NUMERIC_UI_/u)
  assert.throws(() => convertLength(' '.repeat(8193), '1', 'en-US'), /NUMERIC_UI_/u)
  assert.throws(() => convertLength({ ...valid, get inputs() { throw new Error('must not invoke getter') } }, '1', 'en-US'), /NUMERIC_UI_/u)
  const result = convertLength(fixture, '125', 'en-US')
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.outputs) && Object.isFrozen(result.outputs[0])
    && Object.isFrozen(result.outputs[0].exactValue))
})

test('rejects terminal line separators before counting decimal digits, in inputs and every domain field', () => {
  const outputs = [{ unit: 'km', display: exact }]
  const domain = { min: '0', max: '1000', step: '0.5' }
  for (const separator of ['\n', '\r\n', '\u2028', '\u2029']) {
    assert.throws(() => convertLength(fixture, '0.5' + separator, 'en-US'), /NUMERIC_UI_DECIMAL/u)
    for (const [field, value] of Object.entries(domain)) {
      const poisoned = contract(outputs, 'm', { ...domain, [field]: value + separator })
      assert.throws(() => convertLength(poisoned, '0.5', 'en-US'), /NUMERIC_UI_DECIMAL/u, field)
    }
  }
})


test('rejects domains whose reachable exact outputs cannot all be represented safely', () => {
  const range = { min: '0', max: '1000', step: '0.5' }
  assert.throws(() => convertLength(contract([{ unit: 'in', display: exact }], 'm', range), '0', 'en-US'), /PRECISION_LIMIT/u)
  assert.equal(convertLength(contract([{ unit: 'in', display: rounded }], 'm', range), '0', 'en-US').outputs[0].canonicalDisplay, '0.00')
  assert.throws(() => convertLength(contract([{ unit: 'mm', display: exact }], 'km', { min: '0', max: '10000000', step: '1' }), '0', 'en-US'), /MAGNITUDE/u)
  assert.equal(convertLength(contract([{ unit: 'in', display: exact }], 'm', { min: '0', max: '0.13', step: '0.127' }), '0.127', 'en-US').outputs[0].canonicalDisplay, '5')
})


test('native range indices preserve high-offset exact decimals and non-dyadic grids', () => {
  const high = contract([{ unit: 'm', display: exact }], 'm', {
    min: '10000000000', max: '10000000000.001953125', step: '0.0009765625',
  })
  assert.deepEqual(lengthRangeIndex(high, '10000000000.0009765625'), { index: 1, maxIndex: 2 })
  assert.equal(lengthRangeValue(high, '1'), '10000000000.0009765625')
  assert.throws(() => lengthRangeIndex(high, '10000000000.000977'), /DOMAIN/u)
  const negative = contract([{ unit: 'm', display: exact }], 'm', { min: '-1.2', max: '0.7', step: '0.3' })
  assert.deepEqual(lengthRangeIndex(negative, '-0.6'), { index: 2, maxIndex: 6 })
  assert.equal(lengthRangeValue(negative, '6'), '0.6')
  assert.equal(lengthRangeValue(negative, '4'), '0')
  assert.throws(() => lengthRangeIndex(negative, '0.7'), /DOMAIN/u)
  for (const index of ['-1', '7', '1.5', '01', '1e0', '', '1\n'])
    assert.throws(() => lengthRangeValue(negative, index), /NUMERIC_UI_/u)
  const huge = contract([{ unit: 'm', display: exact }], 'm', { min: '0', max: '1000001', step: '1' })
  assert.throws(() => lengthRangeValue(huge, '1'), /RANGE/u)
})
