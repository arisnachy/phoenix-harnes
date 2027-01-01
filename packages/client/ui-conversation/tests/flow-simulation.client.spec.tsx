// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AssistantMarkdown } from '../src/client/chat/AssistantMarkdown.tsx'
import { flowJsonMarker, MAX_FLOW_PREVIEW_BYTES, parseFlowSimulationSpec, withinFlowPreviewBudget } from '../src/client/chat/FlowSimulationSpec.ts'
import { GenerativeUi, parseGenerativeUiBlock, splitGenerativeUiText } from '../src/client/chat/GenerativeUi.tsx'
import fixture from './fixtures/flow-simulation.json'
import { en, es, zh, type ConversationKey } from '../src/client/locales.ts'
import type { ChatViewSlotProps } from '../src/client/contract/slots.ts'

afterEach(cleanup)

describe('native Flow V1 simulation', () => {
  it('accepts a bounded declarative preview and rejects unknown action/schema fields', () => {
    expect(parseGenerativeUiBlock(fixture)).not.toBeNull()
    expect(parseGenerativeUiBlock({ ...fixture, props: { ...fixture.props, onClick: 'run()' } })).toBeNull()
    expect(parseGenerativeUiBlock({ ...fixture, props: { ...fixture.props, inputs: { ...fixture.props.inputs, stock: '75' } } })).toBeNull()
    expect(parseGenerativeUiBlock({ ...fixture, props: { ...fixture.props, labels: { ...fixture.props.labels, outputs: { fake: 'No' } } } })).toBeNull()
    expect(parseGenerativeUiBlock({ ...fixture, props: { ...fixture.props, title: 'x'.repeat(600) } })).toBeNull()
    expect(parseGenerativeUiBlock({ ...fixture, props: { ...fixture.props, labels: JSON.parse('{"__proto__":{}}') } })).toBeNull()
    expect(parseGenerativeUiBlock({ ...fixture,
      props: { ...fixture.props, inputs: { ...fixture.props.inputs, stock: Infinity } },
    })).toBeNull()
  })

  it('accepts optional display labels and rejects non-JSON objects, malformed envelopes and unsafe text', () => {
    const { title, definition, inputs } = fixture.props
    const bare = { ...fixture, props: { title, definition, inputs } }
    const parsed = parseFlowSimulationSpec(bare)
    expect(parsed?.props.subtitle).toBeUndefined()
    expect(parsed?.props.labels).toBeUndefined()
    const partial = parseFlowSimulationSpec({ ...bare, props: { ...bare.props, labels: { nodes: { stock: 'Stock' } } } })
    expect(partial?.props.labels).toEqual({ nodes: { stock: 'Stock' } })
    expect(parseFlowSimulationSpec({ ...bare, props: { ...bare.props, labels: {} } })?.props.labels).toEqual({})
    expect(parseFlowSimulationSpec(Object.assign(Object.create(null), bare))).not.toBeNull()
    for (const invalid of [null, [], 1, new Date(), { ...bare, version: 2 }, { ...bare, component: 'other' },
      { ...bare, [Symbol('private')]: true }, Object.create(bare),
      { ...bare, props: { ...bare.props, title: '   ' } },
      { ...bare, props: { ...bare.props, title: 'x\u0000y' } },
      { ...bare, props: { ...bare.props, subtitle: 4 } },
      { ...bare, props: { ...bare.props, labels: { inputs: { stock: 'x'.repeat(101) } } } },
    ]) expect(parseFlowSimulationSpec(invalid)).toBeNull()
  })

  it('bounds actual serialized bytes and normalized previews, including valid large typed inputs', () => {
    expect(withinFlowPreviewBudget('x'.repeat(MAX_FLOW_PREVIEW_BYTES))).toBe(true)
    expect(withinFlowPreviewBudget('x'.repeat(MAX_FLOW_PREVIEW_BYTES + 1))).toBe(false)
    expect(withinFlowPreviewBudget('á'.repeat(MAX_FLOW_PREVIEW_BYTES / 2 + 1))).toBe(false)
    const keys = Array.from({ length: 16 }, (_, i) => 'field-' + String(i))
    const inputSchema = Object.fromEntries(keys.map(key => [key, 'string']))
    const definition = {
      ...fixture.props.definition, inputSchema, budget: { maxNodes: 16 },
      nodes: keys.map(key => ({ id: key, kind: 'input', key })),
      outputRefs: { first: { node: keys[0], port: 'value' } },
    }
    const input = Object.fromEntries(keys.map(key => [key, 'x'.repeat(4096)]))
    const spec = { ...fixture, props: { title: 'Large typed fixture', definition, inputs: input } }
    expect(parseFlowSimulationSpec({ ...spec, props: { ...spec.props,
      inputs: Object.fromEntries(keys.map(key => [key, 'small'])) } })).not.toBeNull()
    expect(parseFlowSimulationSpec(spec)).toBeNull()
  })

  it('distinguishes unfinished root markers from ordinary and invalid JSON without authorizing a preview', () => {
    const cases = [
      ['plain text', 'none'], ['{"' + 'x'.repeat(129) + '":1}', 'none'],
      ['{"\\uZZZZ":1}', 'none'], ['{"other', 'none'], ['{"co', 'ambiguous'],
      ['{"component"', 'ambiguous'], ['{"component"?', 'none'], ['{"component":', 'ambiguous'],
      ['{"component":"fl', 'ambiguous'], ['{"component":null}', 'none'],
      ['{"component":"flow_simulation","unclosed', 'flow'],
      ['{"component":"flow_simulation","component"', 'duplicate'],
    ] as const
    for (const [source, result] of cases) expect(flowJsonMarker(source)).toBe(result)
  })

  it('renders known number and string outputs with default labels and withholds invalid oversized drafts', () => {
    const { title, definition, inputs } = fixture.props
    const block = parseGenerativeUiBlock({ ...fixture, props: { title, inputs, definition: {
      ...definition, outputRefs: { current: { node: 'stock', port: 'value' }, 'product-name': { node: 'product', port: 'value' } },
    } } })
    if (!block) throw Error('Flow preview not recognized')
    const action = vi.fn()
    const { container } = render(<GenerativeUi block={block} onAction={action} />)
    const outputs = () => within(container.querySelector('[data-flow-outputs]') as HTMLElement)
    expect(outputs().getByText('75')).toBeTruthy()
    expect(outputs().getByText(fixture.props.inputs.product)).toBeTruthy()
    const stock = screen.getByRole('spinbutton', { name: 'stock' })
    fireEvent.change(stock, { target: { value: '125' } })
    expect(outputs().getByText('125')).toBeTruthy()
    const product = screen.getByRole('textbox', { name: 'product' })
    fireEvent.change(product, { target: { value: 'Café nuevo' } })
    expect(outputs().getByText('Café nuevo')).toBeTruthy()
    fireEvent.change(product, { target: { value: 'x'.repeat(4097) } })
    expect(screen.getByRole('alert').textContent).toContain('product')
    expect(container.querySelector('[data-flow-outputs]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Restablecer' }))
    expect(outputs().getByText(fixture.props.inputs.product)).toBeTruthy()
    expect(action).not.toHaveBeenCalled()
  })

  it('replaces the native preview without retaining stale typed drafts when input ports change', () => {
    function replacement(inputSchema: Record<string, string>, inputs: Record<string, boolean | string>) {
      const keys = Object.keys(inputSchema)
      const block = parseGenerativeUiBlock({ component: 'flow_simulation', version: 1, props: {
        title: 'Replacement preview', inputs, definition: {
          schemaVersion: 1, id: 'replacement-preview', version: 1, inputSchema,
          nodes: keys.map(key => ({ id: key, kind: 'input', key })),
          outputRefs: { result: { node: keys[0], port: 'value' } }, budget: { maxNodes: keys.length }, trigger: { kind: 'manual' },
        },
      } })
      if (!block) throw Error('Replacement preview not recognized')
      return block
    }
    const initial = parseGenerativeUiBlock(fixture)
    if (!initial) throw Error('Flow preview not recognized')
    const action = vi.fn()
    const view = render(<GenerativeUi block={initial} onAction={action} />)
    const show = (block: ReturnType<typeof replacement>) => view.rerender(<GenerativeUi block={block} onAction={action} />)
    show(replacement({ stock: 'boolean' }, { stock: true }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'stock' })).toHaveProperty('checked', true)
    show(replacement({ stock: 'string', extra: 'string' }, { stock: 'Nuevo', extra: 'Dato' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'stock' })).toHaveProperty('value', 'Nuevo')
    expect(screen.getByRole('textbox', { name: 'extra' })).toHaveProperty('value', 'Dato')
    expect(screen.getByText('Nuevo')).toBeTruthy()
    expect(action).not.toHaveBeenCalled()
  })

  it('renders the known decision and changes branches from native controls without invoking chat', () => {
    const block = parseGenerativeUiBlock(fixture)
    if (!block) throw Error('Flow preview not recognized')
    const action = vi.fn()
    const { container } = render(<GenerativeUi block={block} onAction={action} />)
    const preview = container.querySelector('[data-generative-ui="flow_simulation"]')!
    expect(preview).not.toBeNull()
    expect(preview.getAttribute('data-effects-executed')).toBe('0')
    expect(preview.getAttribute('data-execution-authorized')).toBe('false')
    const card = within(preview as HTMLElement)
    expect(card.getByText('Sí', { exact: true })).toBeTruthy()
    expect(preview.querySelector('[data-node-id="restock"]')?.getAttribute('data-node-status')).toBe('hypothetical')
    expect(preview.querySelector('[data-node-id="maintain"]')?.getAttribute('data-node-status')).toBe('skipped')
    const stock = card.getByRole('spinbutton', { name: 'Existencias' })
    fireEvent.change(stock, { target: { value: '120' } })
    expect(card.getByText('No', { exact: true })).toBeTruthy()
    expect(preview.querySelector('[data-node-id="restock"]')?.getAttribute('data-node-status')).toBe('skipped')
    expect(preview.querySelector('[data-node-id="maintain"]')?.getAttribute('data-node-status')).toBe('hypothetical')
    expect(card.getByText('Sin calcular', { exact: true })).toBeTruthy()
    fireEvent.click(card.getByRole('checkbox', { name: 'Evaluar reposición' }))
    expect(preview.querySelector('[data-node-id="restock"]')?.getAttribute('data-node-status')).toBe('skipped')
    expect(preview.querySelector('[data-node-id="maintain"]')?.getAttribute('data-node-status')).toBe('skipped')
    fireEvent.change(stock, { target: { value: '' } })
    expect(card.getByRole('alert')).toBeTruthy()
    expect(preview.querySelector('[data-flow-outputs]')).toBeNull()
    fireEvent.click(card.getByRole('button', { name: 'Restablecer' }))
    expect((stock as HTMLInputElement).value).toBe('75')
    expect(card.getByText('Sí', { exact: true })).toBeTruthy()
    expect(action).not.toHaveBeenCalled()
  })

  it('uses the configured locale while preserving authored content', () => {
    const block = parseGenerativeUiBlock(fixture)
    if (!block) throw Error('Flow preview not recognized')
    for (const dictionary of [es, en, zh]) {
      const tr = ((key: ConversationKey) => dictionary[key]) as ChatViewSlotProps['t']
      const view = render(<GenerativeUi block={block} t={tr} />)
      expect(screen.getByText(dictionary['flow.only'])).toBeTruthy()
      expect(screen.getByRole('heading', { name: fixture.props.title })).toBeTruthy()
      expect(screen.getByText(dictionary['flow.yes'], { exact: true })).toBeTruthy()
      expect(screen.getByRole('button', { name: dictionary['flow.reset'] })).toBeTruthy()
      view.unmount()
    }
  })

  it('never exposes oversized or partial Flow fences as literal JSON or executable content', () => {
    const json = JSON.stringify(fixture)
    const valid = '```generative-ui\n' + json + '\n```'
    expect(splitGenerativeUiText(valid).map(s => s.kind)).toEqual(['ui'])
    const incomplete = '```json\n' + json.slice(0, 120)
    expect(splitGenerativeUiText(incomplete, { streaming: true })).toEqual([])
    const oversized = '```generative-ui\n' + json.replace('"subtitle":', '"extra":"' + 'é'.repeat(34000) + '","subtitle":') + '\n```'
    expect(splitGenerativeUiText(oversized).map(s => s.kind)).toEqual(['notice'])
  })

  it('keeps the previous large valid spreadsheet fence contract', () => {
    const sheet = { component: 'spreadsheet', version: 1, props: {
      id: 'large-sheet', title: 'Large fixture', columns: Array.from({ length: 16 }, (_, i) => 'Column ' + String(i)),
      rows: Array.from({ length: 100 }, (_, i) => Array.from({ length: 16 }, (_, j) => (String(i) + ':' + String(j)).padEnd(200, 'x'))),
    } }
    const json = JSON.stringify(sheet)
    expect(new TextEncoder().encode(json).length).toBeGreaterThan(256 * 1024)
    expect(parseGenerativeUiBlock(sheet)).not.toBeNull()
    expect(splitGenerativeUiText('```json\n' + json + '\n```').map(s => s.kind)).toEqual(['ui'])
  })

  it('enforces the byte cap on escaped Flow component names and keys before normalization', () => {
    const json = JSON.stringify(fixture)
    const variants = [
      json.replace('"flow_simulation"', '"flow\\u005fsimulation"'),
      json.replace('"component"', '"\\u0063omponent"'),
      json.replace('"component"', '"\\u0063omponent"').replace('"flow_simulation"', '"flow\\u005fsimulation"'),
    ]
    for (const variant of variants) {
      expect(splitGenerativeUiText('```json\n' + variant + '\n```').map(s => s.kind)).toEqual(['ui'])
      const oversized = variant + ' '.repeat(64 * 1024)
      expect(new TextEncoder().encode(oversized).length).toBeGreaterThan(64 * 1024)
      expect(splitGenerativeUiText('```json\n' + oversized + '\n```').map(s => s.kind)).toEqual(['notice'])
    }
  })

  it('recognizes case and space variants, partial escaped markers, and missing closing fences', () => {
    const json = JSON.stringify(fixture).replace('"component"', '"\\u0063omponent"').replace('"flow_simulation"', '"flow\\u005fsimulation"')
    const partial = '{"\\u0063omponent":"flow\\u005'
    for (const open of ['```JSON\n', '``` JSON\n', '``` \tJsOn\t\r\n']) {
      expect(splitGenerativeUiText(open + partial, { streaming: true })).toEqual([])
      expect(splitGenerativeUiText(open + json, { streaming: true })).toEqual([])
      expect(splitGenerativeUiText(open + json).map(s => s.kind)).toEqual(['ui'])
      expect(splitGenerativeUiText(open + partial).map(s => s.kind)).toEqual(['notice'])
    }
    expect(splitGenerativeUiText('```json\n{"component":"flow_sim', { streaming: true })).toEqual([])
    expect(splitGenerativeUiText(json).map(s => s.kind)).toEqual(['ui'])
    expect(splitGenerativeUiText(partial, { streaming: true })).toEqual([])
    expect(splitGenerativeUiText('```json\n{"\\u0063ompo', { streaming: true })).toEqual([])
    expect(splitGenerativeUiText('```json\n{"color":"blue', { streaming: true })).toEqual([{ kind: 'markdown', text: '```json\n{"color":"blue' }])
  })

  it('does not interpret arbitrary JSON or code mentioning nested Flow strings as a machine interface', () => {
    const samples = [
      '``` JSON\n{"component":"foreign_data","value":1}',
      '```json\n{"example":{"component":"flow_simulation"}}',
      '```js\nconst sample = {"component":"flow_simulation"};',
      '{"example":{"component":"flow_simulation"}}',
      '````js\n```json\n' + JSON.stringify(fixture) + '\n```\n````',
    ]
    for (const text of samples) {
      expect(splitGenerativeUiText(text, { streaming: true })).toEqual([{ kind: 'markdown', text }])
      expect(splitGenerativeUiText(text)).toEqual([{ kind: 'markdown', text }])
    }
  })


  it('consumes extra bare Flow blocks after the render cap without consuming ordinary JSON', () => {
    const json = JSON.stringify(fixture)
    const overflow = json.replace('"component"', '"\\u0063omponent"')
    const ordinary = '{"notFlow":true}'
    for (const prefix of [Array(6).fill(json).join('\n'), Array(6).fill('```generative-ui\n' + json + '\n```').join('\n')]) {
      const segments = splitGenerativeUiText(prefix + '\n' + overflow + '\n' + ordinary)
      expect(segments.filter(s => s.kind === 'ui')).toHaveLength(6)
      expect(segments.filter(s => s.kind === 'notice')).toHaveLength(1)
      expect(segments.filter(s => s.kind === 'markdown').map(s => s.text).join('')).toContain(ordinary)
      expect(segments.filter(s => s.kind === 'markdown').map(s => s.text).join('')).not.toContain('flow_simulation')
      const partial = splitGenerativeUiText(prefix + '\n{"component":"flow_sim', { streaming: true })
      expect(partial.filter(s => s.kind === 'markdown').map(s => s.text).join('')).not.toContain('flow_sim')
    }
  })

  it('renders localized Flow recovery notices without invoking a model retry', () => {
    const action = vi.fn()
    const english = ((key: ConversationKey) => en[key]) as ChatViewSlotProps['t']
    const view = render(<AssistantMarkdown blocks={[{ kind: 'text', text: '``` JSON\n{"component":"flow_sim' }]}
      streaming={false} renderMessageImages={() => null} t={english} onUiAction={action} />)
    expect(screen.getByText(en['flow.incompletePreview'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: /recuperar/i })).toBeNull()
    expect(action).not.toHaveBeenCalled()
    view.unmount()
    const chinese = ((key: ConversationKey) => zh[key]) as ChatViewSlotProps['t']
    render(<AssistantMarkdown blocks={[{ kind: 'text', text: '```json\n{"component":"flow_simulation","version":1,"props":{}}\n```' }]}
      streaming={false} renderMessageImages={() => null} t={chinese} />)
    expect(screen.getByText(zh['flow.invalidPreview'])).toBeTruthy()
  })

  it('rejects own accessors and duplicate component keys without executing or parsing oversized Flow JSON', () => {
    const get = vi.fn(() => fixture.props)
    const unsafe = { component: 'flow_simulation', version: 1, get props() { return get() } }
    expect(parseFlowSimulationSpec(unsafe)).toBeNull()
    expect(get).not.toHaveBeenCalled()
    const json = JSON.stringify(fixture)
    const duplicate = json.replace('"component":"flow_simulation"', '"component":"flow_simulation","component":"flow_simulation"')
    expect(splitGenerativeUiText('```json\n' + duplicate + '\n```').map(s => s.kind)).toEqual(['notice'])
    const oversized = json.replace('"component"', '"\\u0063omponent"') + ' '.repeat(64 * 1024)
    const spy = vi.spyOn(JSON, 'parse')
    try {
      expect(splitGenerativeUiText('```json\n' + oversized + '\n```').map(s => s.kind)).toEqual(['notice'])
      expect(spy.mock.calls.every(([source]) => source.length < 64 * 1024)).toBe(true)
    } finally { spy.mockRestore() }
  })

})
