/** Pure, opt-in dimensional numeric display contract. No I/O, DOM, scripts or permissions. */

/** Reviewed unit identifiers; factors are exact rational metres. */
export type LengthUnit = 'mm' | 'cm' | 'm' | 'km' | 'in'
/** Exact terminating decimal, or explicit half-away-from-zero display rounding. */
export type NumericDisplayPolicy = { readonly mode: 'exact_decimal' }
  | { readonly mode: 'rounded'; readonly digits: number; readonly rounding: 'half_away_from_zero' }
/** JSON-only length conversion definition. A caller cannot provide an oracle or scale factor. */
export interface LengthConversionContract {
  readonly kind: 'length_conversion'
  readonly version: 1
  readonly inputUnit: LengthUnit
  readonly outputs: readonly { readonly unit: LengthUnit; readonly display: NumericDisplayPolicy }[]
  readonly domain?: { readonly min: string; readonly max: string; readonly step: string }
}
/** Separate exact mathematics, canonical display decimal and localized visible text. */
export interface NumericUiOutput {
  readonly unit: LengthUnit
  readonly exactValue: { readonly numerator: string; readonly denominator: string }
  readonly canonicalDisplay: string
  readonly text: string
  readonly approximate: boolean
  readonly roundingChanged: boolean
  readonly precisionDigits: number
}
interface Rational { readonly n: bigint; readonly d: bigint }
const SCALE: Readonly<Record<LengthUnit, Rational>> = Object.freeze({
  mm: { n: 1n, d: 1000n }, cm: { n: 1n, d: 100n }, m: { n: 1n, d: 1n },
  km: { n: 1000n, d: 1n }, in: { n: 127n, d: 5000n },
})
const MAX_CONTRACT_CHARS = 8192
const MAX_PRECISION = 10
const MAX_MAGNITUDE = 1_000_000_000_000n
const MAX_RATIONAL_DIGITS = 32
const fail = (reason: string): never => { throw Error('NUMERIC_UI_' + reason) }
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const abs = (n: bigint): bigint => n < 0n ? -n : n
function exactKeys(v: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
}
function unit(v: unknown): LengthUnit {
  if (typeof v !== 'string' || !Object.hasOwn(SCALE, v)) return fail('UNIT')
  return v as LengthUnit
}
function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) { const rem = a % b; a = b; b = rem }
  return a
}
function normalized(n: bigint, d: bigint): Rational {
  if (d === 0n) return fail('DIV_ZERO')
  if (d < 0n) { n = -n; d = -d }
  const divisor = gcd(abs(n), d)
  const out = { n: n / divisor, d: d / divisor }
  if (abs(out.n).toString().length > MAX_RATIONAL_DIGITS || out.d.toString().length > MAX_RATIONAL_DIGITS)
    return fail('MAGNITUDE')
  return out
}
function bounded(value: Rational): Rational {
  if (abs(value.n) > MAX_MAGNITUDE * value.d) return fail('MAGNITUDE')
  return value
}
function decimal(raw: unknown): Rational {
  // Canonical ASCII decimal language only: no coercion, locale guessing or exponents.
  if (typeof raw !== 'string' || raw.length > 26 || !/^-?(?:0|[1-9]\d{0,12})(?:\.\d{1,10})?$/u.test(raw))
    return fail('DECIMAL')
  const negative = raw.startsWith('-')
  const [whole, fraction = ''] = (negative ? raw.slice(1) : raw).split('.')
  if (whole === undefined) return fail('DECIMAL')
  const numerator = BigInt(whole + fraction)
  if (negative && numerator === 0n) return fail('DECIMAL')
  return bounded(normalized(negative ? -numerator : numerator, 10n ** BigInt(fraction.length)))
}
function compare(a: Rational, b: Rational): number {
  const delta = a.n * b.d - b.n * a.d
  return delta < 0n ? -1 : delta > 0n ? 1 : 0
}
function divide(a: Rational, b: Rational): Rational { return normalized(a.n * b.d, a.d * b.n) }
function multiply(a: Rational, b: Rational): Rational { return normalized(a.n * b.n, a.d * b.d) }
function subtract(a: Rational, b: Rational): Rational { return normalized(a.n * b.d - b.n * a.d, a.d * b.d) }
function add(a: Rational, b: Rational): Rational { return normalized(a.n * b.d + b.n * a.d, a.d * b.d) }
function domainGrid(domain: NonNullable<LengthConversionContract['domain']>) {
  const min = decimal(domain.min), max = decimal(domain.max), step = decimal(domain.step)
  const count = divide(subtract(max, min), step)
  const steps = count.n / count.d
  return { min, max, step, steps, last: add(min, multiply(step, { n: steps, d: 1n })) }
}
function converted(value: Rational, input: LengthUnit, output: LengthUnit): Rational {
  return divide(multiply(value, SCALE[input]), SCALE[output])
}
function proveGrid(contract: LengthConversionContract): void {
  if (contract.domain === undefined) return
  const grid = domainGrid(contract.domain)
  for (const output of contract.outputs) {
    const first = bounded(converted(grid.min, contract.inputUnit, output.unit))
    const last = bounded(converted(grid.last, contract.inputUnit, output.unit))
    // All reachable values lie between the two endpoints. Exact display is closed under addition
    // when the first value and the converted step both terminate within the display precision.
    if (output.display.mode === 'exact_decimal') {
      exactDecimal(first); exactDecimal(last)
      if (grid.steps > 0n) exactDecimal(converted(grid.step, contract.inputUnit, output.unit))
    }
  }
}

const MAX_RANGE_INDEX = 1_000_000n
function indexedGrid(contractJson: string) {
  const contract = parseContract(contractJson)
  if (contract.domain === undefined) return fail('DOMAIN')
  proveGrid(contract)
  const grid = domainGrid(contract.domain)
  if (grid.steps > MAX_RANGE_INDEX) return fail('RANGE')
  return grid
}

/** Native slider position is a bounded integer, never a floating-point physical value.
 * @param contractJson - validated canonical length conversion domain.
 * @param canonicalInput - exact on-grid physical value.
 * @returns exact integer index and last reachable index.
 */
export function lengthRangeIndex(
  contractJson: string, canonicalInput: string,
): Readonly<{ index: number; maxIndex: number }> {
  const grid = indexedGrid(contractJson)
  const input = decimal(canonicalInput)
  const offset = divide(subtract(input, grid.min), grid.step)
  if (offset.d !== 1n || offset.n < 0n || offset.n > grid.steps) return fail('DOMAIN')
  return Object.freeze({ index: Number(offset.n), maxIndex: Number(grid.steps) })
}

/** Map a native slider's bounded unsigned integer text to an exact physical decimal.
 * @param contractJson - validated canonical length conversion domain.
 * @param index - native slider position, not a physical quantity.
 * @returns exact canonical decimal value of the selected physical grid point.
 */
export function lengthRangeValue(contractJson: string, index: string): string {
  if (typeof index !== 'string' || !/^(?:0|[1-9]\d{0,6})$/u.test(index)) return fail('RANGE')
  const grid = indexedGrid(contractJson), position = BigInt(index)
  if (position > grid.steps) return fail('RANGE')
  return exactDecimal(add(grid.min, multiply(grid.step, { n: position, d: 1n }))).text
}
function policy(raw: unknown): NumericDisplayPolicy {
  if (!isRecord(raw)) return fail('DISPLAY')
  if (raw.mode === 'exact_decimal' && exactKeys(raw, ['mode'])) return Object.freeze({ mode: 'exact_decimal' })
  if (raw.mode !== 'rounded' || !exactKeys(raw, ['mode', 'digits', 'rounding'])
    || typeof raw.digits !== 'number' || !Number.isInteger(raw.digits) || raw.digits < 0 || raw.digits > MAX_PRECISION
    || raw.rounding !== 'half_away_from_zero') return fail('DISPLAY')
  return Object.freeze({ mode: 'rounded', digits: raw.digits, rounding: 'half_away_from_zero' })
}
function parseContract(json: unknown): LengthConversionContract {
  // Only JSON text crosses this boundary; no getter/proxy/function supplied by a model is visited.
  if (typeof json !== 'string' || json.length > MAX_CONTRACT_CHARS
    || new TextEncoder().encode(json).byteLength > MAX_CONTRACT_CHARS) return fail('CONTRACT')
  let input: unknown
  try { input = JSON.parse(json) as unknown } catch { return fail('CONTRACT') }
  if (!isRecord(input) || !exactKeys(input, ['version', 'kind', 'inputUnit', 'outputs',
    ...(Object.hasOwn(input, 'domain') ? ['domain'] : [])]) || input.version !== 1 || input.kind !== 'length_conversion'
    || !Array.isArray(input.outputs) || input.outputs.length < 1 || input.outputs.length > 6) return fail('CONTRACT')
  const inputUnit = unit(input.inputUnit)
  const seen = new Set<LengthUnit>()
  const outputs = (input.outputs as unknown[]).map((output) => {
    if (!isRecord(output) || !exactKeys(output, ['unit', 'display'])) return fail('OUTPUT')
    const outputUnit = unit(output.unit)
    if (seen.has(outputUnit)) return fail('OUTPUT')
    seen.add(outputUnit)
    return Object.freeze({ unit: outputUnit, display: policy(output.display) })
  })
  let domain: LengthConversionContract['domain']
  if (Object.hasOwn(input, 'domain')) {
    const d = input.domain
    if (!isRecord(d) || !exactKeys(d, ['min', 'max', 'step']) || typeof d.min !== 'string'
      || typeof d.max !== 'string' || typeof d.step !== 'string') return fail('DOMAIN')
    if (compare(decimal(d.min), decimal(d.max)) > 0 || decimal(d.step).n <= 0n) return fail('DOMAIN')
    domain = Object.freeze({ min: d.min, max: d.max, step: d.step })
  }
  return Object.freeze({ version: 1, kind: 'length_conversion', inputUnit, outputs: Object.freeze(outputs),
    ...(domain === undefined ? {} : { domain }) })
}
function fixedDecimal(scaled: bigint, digits: number): string {
  const magnitude = abs(scaled).toString().padStart(digits + 1, '0')
  const sign = scaled < 0n ? '-' : ''
  return digits === 0 ? sign + magnitude : sign + magnitude.slice(0, -digits) + '.' + magnitude.slice(-digits)
}
function exactDecimal(value: Rational): { text: string; digits: number } {
  for (let digits = 0; digits <= MAX_PRECISION; digits++) {
    const scaled = value.n * 10n ** BigInt(digits)
    if (scaled % value.d === 0n) return { text: fixedDecimal(scaled / value.d, digits), digits }
  }
  return fail('PRECISION_LIMIT')
}
function roundDecimal(value: Rational, digits: number): { text: string; changed: boolean } {
  const scale = 10n ** BigInt(digits)
  const scaled = abs(value.n) * scale
  let quotient = scaled / value.d
  if (2n * (scaled % value.d) >= value.d) quotient++
  if (value.n < 0n) quotient = -quotient
  return { text: fixedDecimal(quotient, digits), changed: quotient * value.d !== value.n * scale }
}
function localization(locale: unknown) {
  if (typeof locale !== 'string' || locale.length > 35 || !/^[A-Za-z0-9-]+$/u.test(locale)) return fail('LOCALE')
  let canonical: string
  try {
    const supported = Intl.NumberFormat.supportedLocalesOf([locale])
    if (supported[0] === undefined) return fail('LOCALE')
    canonical = supported[0]
  } catch { return fail('LOCALE') }
  const integers = new Intl.NumberFormat(canonical, { maximumFractionDigits: 0 })
  const digits = new Intl.NumberFormat(canonical, { maximumFractionDigits: 0, useGrouping: false })
  const decimalMark = new Intl.NumberFormat(canonical, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    .formatToParts(1.1).find(part => part.type === 'decimal')?.value
  if (decimalMark === undefined) return fail('LOCALE')
  // Format integer BigInt natively; insert fraction digits without converting exact decimal to binary floating-point.
  const display = (canonicalDecimal: string): string => {
    const [whole, fraction] = canonicalDecimal.split('.')
    if (whole === undefined) return fail('DECIMAL')
    const integer = BigInt(whole)
    const parts = integers.formatToParts(integer === 0n && whole.startsWith('-') ? -0 : integer)
    if (fraction === undefined) return parts.map(part => part.value).join('')
    const lastInteger = parts.findLastIndex(part => part.type === 'integer')
    if (lastInteger < 0) return fail('LOCALE')
    // fraction is a validated canonical ASCII decimal digit sequence.
    let localFraction = ''
    for (let i = 0; i < fraction.length; i++) localFraction += digits.format(Number(fraction.charAt(i)))
    return parts.map((part, i) => part.value + (i === lastInteger ? decimalMark + localFraction : '')).join('')
  }
  const precision = (places: number): string => {
    const count = digits.format(places)
    const lang = canonical.split('-')[0]?.toLowerCase()
    if (lang === 'es') return count + ' dec.'
    if (lang === 'zh') return count + ' 位小数'
    if (lang === 'en') return count + (places === 1 ? ' decimal place' : ' decimal places')
    return count + ' d.p.'
  }
  return { display, precision }
}

/** Convert using independently fixed exact unit factors and an explicit visible display policy.
 * @param contractJson - bounded JSON length contract, never caller-provided expected values or scale factors.
 * @param canonicalInput - exact ASCII decimal string, respecting optional min/max/step domain.
 * @param locale - actual supported configured locale for formatting only.
 * @returns immutable exact rational and localized display snapshots; no UI or external behavior was tested.
 */
export function convertLength(
  contractJson: string, canonicalInput: string, locale: string,
): Readonly<{
  kind: 'length_conversion'
  version: 1
  inputUnit: LengthUnit
  input: string
  outputs: readonly NumericUiOutput[]
}> {
  const contract = parseContract(contractJson)
  proveGrid(contract)
  const input = decimal(canonicalInput)
  if (contract.domain !== undefined) {
    const min = decimal(contract.domain.min), max = decimal(contract.domain.max), step = decimal(contract.domain.step)
    if (compare(input, min) < 0 || compare(input, max) > 0 || divide(subtract(input, min), step).d !== 1n) return fail('DOMAIN')
  }
  const format = localization(locale)
  const outputs = contract.outputs.map((output): NumericUiOutput => {
    const value = bounded(converted(input, contract.inputUnit, output.unit))
    const approximate = output.display.mode === 'rounded'
    const exactValue = Object.freeze({ numerator: value.n.toString(), denominator: value.d.toString() })
    if (output.display.mode === 'exact_decimal') {
      const rendered = exactDecimal(value)
      return Object.freeze({ unit: output.unit, exactValue, canonicalDisplay: rendered.text,
        text: format.display(rendered.text) + ' ' + output.unit, approximate, roundingChanged: false, precisionDigits: rendered.digits })
    }
    const rendered = roundDecimal(value, output.display.digits)
    return Object.freeze({ unit: output.unit, exactValue, canonicalDisplay: rendered.text,
      text: '≈ ' + format.display(rendered.text) + ' ' + output.unit + ' (' + format.precision(output.display.digits) + ')',
      approximate, roundingChanged: rendered.changed, precisionDigits: output.display.digits })
  })
  return Object.freeze({ kind: 'length_conversion' as const, version: 1 as const,
    inputUnit: contract.inputUnit, input: exactDecimal(input).text, outputs: Object.freeze(outputs) })
}
