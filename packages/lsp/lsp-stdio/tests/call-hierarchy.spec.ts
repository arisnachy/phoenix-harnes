import { describe, expect, it } from 'vitest'
import { normalizeCallEdges, prepareCallItems, requestMethod, supportsOperation } from '../src/translate.ts'

const range = { start: { line: 0, character: 1 }, end: { line: 0, character: 5 } }
const a = { name: 'caller', uri: 'file:///caller.ts', kind: 12, range, selectionRange: range, data: { private: 'server-only' } }
const b = { ...a, name: 'callee', uri: 'file:///callee.ts' }

describe('direct call hierarchy protocol', () => {
  it('negotiates the explicit provider feature and requests preparation', () => {
    for (const operation of ['incomingCalls', 'outgoingCalls'] as const) {
      expect(requestMethod(operation)).toBe('textDocument/prepareCallHierarchy')
      expect(supportsOperation({}, operation)).toBe(false)
      expect(supportsOperation({ callHierarchyProvider: false }, operation)).toBe(false)
      expect(supportsOperation({ callHierarchyProvider: true }, operation)).toBe(true)
      expect(supportsOperation({ callHierarchyProvider: { workDoneProgress: false } }, operation)).toBe(true)
    }
  })
  it('keeps opaque data only for a server roundtrip and normalizes directed endpoints', () => {
    const [prepared] = prepareCallItems([a])
    expect(prepared?.wire).toBe(a)
    expect(prepared?.node).toEqual({ name: a.name, uri: a.uri, range })
    const caller = prepareCallItems([a])[0]!.node
    const callee = prepareCallItems([b])[0]!.node
    const expected = [{ from: caller, to: callee, fromRanges: [range] }]
    expect(normalizeCallEdges([{ from: a, fromRanges: [range] }], callee, true)).toEqual(expected)
    expect(normalizeCallEdges([{ to: b, fromRanges: [range] }], caller, false)).toEqual(expected)
    expect(JSON.stringify(expected)).not.toContain('server-only')
  })
  it('fails closed on malformed data, and bounds hierarchy fanout', () => {
    const target = prepareCallItems([a])[0]!.node
    expect(prepareCallItems(null)).toEqual([])
    expect(normalizeCallEdges(null, target, true)).toEqual([])
    expect(() => prepareCallItems(undefined)).toThrow(/prepareCallHierarchy/)
    expect(() => prepareCallItems([{}])).toThrow(/item fields/)
    expect(() => prepareCallItems(Array(17).fill(a))).toThrow(expect.objectContaining({ code: 'LSP_CALL_HIERARCHY_LIMIT' }))
    expect(() => normalizeCallEdges(undefined, target, false)).toThrow(/hierarchy response/)
    expect(() => normalizeCallEdges([{}], target, true)).toThrow(/item/)
    expect(() => normalizeCallEdges([{ from: a, fromRanges: [{}] }], target, true)).toThrow(/ranges/)
    expect(() => normalizeCallEdges(Array(5001).fill({}), target, false)).toThrow(expect.objectContaining({ code: 'LSP_CALL_HIERARCHY_LIMIT' }))
  })
})
