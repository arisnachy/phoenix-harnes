// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { calculateSmartForm, initialSmartValues, parseSmartForm } from '../src/client/chat/SmartFormEngine.ts'
import { SmartFormWorkspace } from '../src/client/chat/SmartFormSurface.tsx'
import { parseGenerativeUiBlock } from '../src/client/chat/GenerativeUi.tsx'
import { savedForms, savedRuns } from '../src/client/chat/SmartFormLibrary.ts'

const exact = { mode: 'exact_decimal' }
const rounded = { mode: 'rounded', digits: 2, rounding: 'half_away_from_zero' }
const form = {
  component: 'smart_form', version: 1, props: { id: 'length-demo', title: 'Conversor de longitud', kind: 'calculator',
    fields: [{ id: 'meters', label: 'Longitud', type: 'range', unit: 'm' }],
    unitConversion: { version: 1, domain: { min: '0', max: '1000', step: '0.5', default: '10' }, outputs: [
      { id: 'km', label: 'Kilómetros', unit: 'km', display: exact },
      { id: 'cm', label: 'Centímetros', unit: 'cm', display: exact },
    ] },
  },
}
afterEach(() => { cleanup(); localStorage.clear(); document.documentElement.lang = '' })

function parsed() {
  const result = parseSmartForm(form)
  expect(result).not.toBeNull()
  if (result === null) throw Error('Native unit conversion form was not parsed')
  return result
}

describe('opt-in native numeric conversion forms', () => {
  it('admits through the public Generative UI renderer and keeps exact decimal state', () => {
    const spec = parsed()
    expect(parseGenerativeUiBlock(form)?.component).toBe('smart_form')
    expect(initialSmartValues(spec)).toEqual({ meters: '10' })
    const result = calculateSmartForm(spec, { meters: '125' }, undefined, 'en-US')
    expect(result.ready).toBe(true)
    expect(result.outputs[0]).toMatchObject({ value: '0.125', text: '0.125 km', numeric: {
      locale: 'en-US', canonicalDisplay: '0.125', unit: 'km', approximate: false,
      exactValue: { numerator: '1', denominator: '8' },
    } })
    expect(calculateSmartForm(spec, { meters: '0.5' }, undefined, 'en-US').outputs[0]?.text).toBe('0.0005 km')
    expect(calculateSmartForm(spec, { meters: '999.5' }, undefined, 'en-US').outputs[0]?.text).toBe('0.9995 km')
    for (const invalid of ['0.25', '-0.5', '1000.5', '1e2', '0.5\n', '']) {
      const attempt = calculateSmartForm(spec, { meters: invalid }, undefined, 'en-US')
      expect(attempt.ready).toBe(false)
      expect(attempt.outputs[0]?.value).toBeNull()
    }
  })

  it('renders exact visible outputs, uses actual configured locale, updates accessibly, and resets', () => {
    document.documentElement.lang = 'es-ES'
    const spec = parsed(), onAction = vi.fn()
    const view = render(<SmartFormWorkspace initial={spec} onAction={onAction} />)
    const slider = screen.getByRole('slider', { name: /Longitud/u })
    expect(screen.getByText('0,01 km')).not.toBeNull()
    fireEvent.change(slider, { target: { value: '250' } })
    expect(screen.getByText('0,125 km')).not.toBeNull()
    expect(screen.queryByText('0,13 km')).toBeNull()
    expect(screen.getByText('0,125 km').closest('[aria-live="polite"]')).not.toBeNull()
    fireEvent.change(slider, { target: { value: '1' } })
    expect(screen.getByText('0,0005 km')).not.toBeNull()
    fireEvent.change(slider, { target: { value: '1999' } })
    expect(screen.getByText('0,9995 km')).not.toBeNull()
    document.documentElement.lang = 'en-US'
    view.rerender(<SmartFormWorkspace initial={spec} onAction={onAction} />)
    expect(screen.getByText('0.9995 km')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar' }))
    expect((slider as HTMLInputElement).value).toBe('20')
    expect(screen.getByText('0.01 km')).not.toBeNull()
    expect(onAction).not.toHaveBeenCalled()
    expect(savedRuns()).toEqual([])
  })

  it('renders rounded value with visible and spoken approximation and persists exact data only after consent', () => {
    document.documentElement.lang = 'en-US'
    const raw = structuredClone(form)
    raw.props.unitConversion.outputs[0]!.display = rounded
    const spec = parseSmartForm(raw)
    if (spec === null) throw Error('Rounded conversion not parsed')
    render(<SmartFormWorkspace initial={spec} />)
    fireEvent.change(screen.getByRole('slider', { name: /Longitud/u }), { target: { value: '250' } })
    const value = screen.getByText('≈ 0.13 km (2 decimal places)')
    expect(value.closest('output')?.getAttribute('aria-label')).toContain('Approximately')
    expect(savedRuns()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: /Guardar plantilla/u }))
    expect(savedForms()[0]?.spec.props.unitConversion).toEqual(raw.props.unitConversion)
    fireEvent.click(screen.getByRole('checkbox', { name: /Autorizo guardar/u }))
    fireEvent.click(screen.getByRole('button', { name: /Guardar resultado/u }))
    expect(savedRuns()[0]).toMatchObject({ inputs: { meters: '125' }, outputs: [{ id: 'km', value: '1/8',
      numeric: { locale: 'en-US', exactValue: { numerator: '1', denominator: '8' }, approximate: true } }, expect.any(Object)] })
  })

  it('rejects rounded authored JSON numbers, oversized ranges, and incomplete output grids', () => {
    const base = form.props
    const raw = (domain: unknown, unit = 'm', output = 'km', display = exact, type = 'range') => ({ ...form, props: {
      ...base, fields: [{ ...base.fields[0], type, unit }], unitConversion: { version: 1, domain,
        outputs: [{ id: 'out', label: 'Result', unit: output, display }] },
    } })
    const tiny = { min: '999999999999', max: '999999999999.0000000001', step: '0.0000000001', default: '999999999999' }
    const roundedAuthored = JSON.parse('{"min":999999999999,"max":999999999999.0000000001,"step":0.0000000001,"default":999999999999}') as unknown
    expect(parseSmartForm(raw(roundedAuthored))).toBeNull()
    expect(parseSmartForm(raw(tiny, 'm', 'm'))).not.toBeNull()
    expect(parseSmartForm(raw({ min: '0', max: '1', step: '0.1', default: '0' }))).not.toBeNull()
    expect(parseSmartForm(raw({ min: '0', max: '1000001', step: '1', default: '0' }, 'm', 'm'))).toBeNull()
    document.documentElement.lang = 'en-US'
    const editor = parseSmartForm(raw(tiny, 'm', 'm', exact, 'number'))
    if (editor === null) throw Error('Canonical decimal text editor was not admitted')
    render(<SmartFormWorkspace initial={editor} />)
    const input = screen.getByRole('textbox', { name: /Longitud/u })
    fireEvent.change(input, { target: { value: tiny.max } })
    expect(calculateSmartForm(editor, { meters: tiny.max }).outputs[0]?.numeric?.canonicalDisplay).toBe(tiny.max)
    expect(screen.getByText(new Intl.NumberFormat('en-US').format(999999999999) + '.0000000001 m')).not.toBeNull()
    const range = { min: '0', max: '1000', step: '0.5', default: '0' }
    expect(parseSmartForm(raw(range, 'm', 'in'))).toBeNull()
    expect(parseSmartForm(raw(range, 'm', 'in', rounded))).not.toBeNull()
    expect(parseSmartForm(raw({ min: '0', max: '10000000', step: '1', default: '0' }, 'km', 'mm'))).toBeNull()
    expect(parseSmartForm(raw({ min: '0', max: '0.6', step: '0.5', default: '0' }, 'm', 'km', exact, 'number'))).not.toBeNull()
  })

  it('uses native integer indices but presents and resets the exact physical value at a high offset', () => {
    document.documentElement.lang = 'en-US'
    const raw = { ...form, props: { ...form.props, unitConversion: { version: 1, domain: {
      min: '10000000000', max: '10000000000.001953125', step: '0.0009765625', default: '10000000000',
    }, outputs: [{ id: 'physical', label: 'Physical value', unit: 'm', display: exact }] } } }
    const spec = parseSmartForm(raw)
    if (spec === null) throw Error('Exact indexed slider not admitted')
    render(<SmartFormWorkspace initial={spec} />)
    const slider = screen.getByRole('slider', { name: /Longitud/u })
    if (!(slider instanceof HTMLInputElement)) throw Error('Expected an actual numeric range input')
    expect([slider.min, slider.max, slider.step, slider.value]).toEqual(['0', '2', '1', '0'])
    fireEvent.change(slider, { target: { value: '1' } })
    expect(slider.getAttribute('aria-valuetext')).toBe('10000000000.0009765625 m')
    expect(screen.getByText('10,000,000,000.0009765625 m')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar' }))
    expect(slider.value).toBe('0')
    expect(slider.getAttribute('aria-valuetext')).toBe('10000000000 m')
  })


  it('rejects legacy-shaped authored numeric bounds that already lost decimal precision in JSON.parse', () => {
    const field = JSON.parse('{"id":"meters","label":"Length","type":"range","unit":"m","min":999999999999,"max":999999999999.0000000001,"step":1,"default":999999999999}') as unknown
    const rounded = { ...form, props: { ...form.props, fields: [field], unitConversion: { version: 1,
      outputs: [{ id: 'out', label: 'Result', unit: 'm', display: exact }],
    } } }
    expect(parseSmartForm(rounded)).toBeNull()
  })

  it('rejects malformed, ambiguous, executable or wrong dimension definitions without expression fallback', () => {
    const props = form.props
    for (const bad of [
      { ...props, unitConversion: { ...props.unitConversion, expected: { km: '0.13' } } },
      { ...props, unitConversion: { ...props.unitConversion, script: 'alert(1)' } },
      { ...props, unitConversion: { ...props.unitConversion, outputs: [{ id: 'kg', label: 'Peso', unit: 'kg', display: exact }] } },
      { ...props, unitConversion: { ...props.unitConversion, outputs: [{ id: 'meters', label: 'Conflicto', unit: 'm', display: exact }] } },
      { ...props, unitConversion: { ...props.unitConversion, domain: { ...props.unitConversion.domain, default: '0.25' } } },
      { ...props, unitConversion: { ...props.unitConversion, domain: { ...props.unitConversion.domain, step: '0' } } },
      { ...props, fields: [{ ...props.fields[0], type: 'text' }] },
      { ...props, outputs: [{ id: 'legacy', label: 'Ambiguo', expression: { field: 'meters' } }] },
    ]) expect(parseGenerativeUiBlock({ ...form, props: bad })).toBeNull()
  })
})
