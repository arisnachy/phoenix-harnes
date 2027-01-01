/** Bounded native Flow preview. The model supplies data, never executable code or actions. */
import { simulateFlow, validateFlowDefinition, type FlowDefinition, type FlowValue } from '@phoenix-ai/dsh-workflow/flow'

/** Maximum UTF-8 byte length of one serialized Flow preview. */
export const MAX_FLOW_PREVIEW_BYTES = 64 * 1024
type Labels = Readonly<Record<string, string>>
/** Immutable, versioned, browser-only Flow preview with typed inputs and optional labels. */
export interface FlowSimulationSpec {
  readonly component: 'flow_simulation'
  readonly version: 1
  readonly props: {
    readonly title: string
    readonly subtitle?: string
    readonly definition: FlowDefinition
    readonly inputs: Readonly<Record<string, FlowValue>>
    readonly labels?: { readonly inputs?: Labels; readonly nodes?: Labels; readonly outputs?: Labels }
  }
}

function dataRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('FLOW_PREVIEW_RECORD')
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw Error('FLOW_PREVIEW_RECORD')
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value'))
      throw Error('FLOW_PREVIEW_FIELD')
  }
  if (Object.getOwnPropertySymbols(value).length) throw Error('FLOW_PREVIEW_FIELD')
  return value as Record<string, unknown>
}
function fields(value: unknown, mandatory: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  const record = dataRecord(value)
  if (mandatory.some(key => !Object.hasOwn(record, key))
    || Object.keys(record).some(key => !mandatory.includes(key) && !optional.includes(key)))
    throw Error('FLOW_PREVIEW_FIELD')
  return record
}
function safeText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw Error('FLOW_PREVIEW_TEXT')
  return value
}
function labels(value: unknown, allowed: readonly string[]): Labels | undefined {
  if (value === undefined) return undefined
  const record = dataRecord(value)
  if (Object.keys(record).some(key => !allowed.includes(key))) throw Error('FLOW_PREVIEW_LABEL')
  return Object.freeze(Object.fromEntries(Object.entries(record).map(([key, text]) => [key, safeText(text, 100)])))
}

/**
 * Admit one immutable browser-only V1 simulation. Accept already parsed JSON,
 * not a live proxy or objects supplied by other runtimes; own-data checks
 * reject accessors, inherited fields and unsafe keys before reading them. The Flow contract validates
 * the exact input ports and the canonical graph; no recipe body is accepted.
 * @param value - Already parsed JSON envelope to validate.
 * @returns A normalized immutable preview, or null if invalid.
 */
export function parseFlowSimulationSpec(value: unknown): FlowSimulationSpec | null {
  try {
    const envelope = fields(value, ['component', 'version', 'props'])
    if (envelope.component !== 'flow_simulation' || envelope.version !== 1) return null
    const props = fields(envelope.props, ['title', 'definition', 'inputs'], ['subtitle', 'labels'])
    const title = safeText(props.title, 180)
    const subtitle = props.subtitle === undefined ? undefined : safeText(props.subtitle, 240)
    const { definition } = validateFlowDefinition(props.definition)
    // The existing pure simulator verifies every exact typed input. Its outputs
    // are not retained by the parser; rendering recomputes from current drafts.
    simulateFlow(definition, props.inputs)
    const inputs = Object.freeze({ ...dataRecord(props.inputs) }) as Readonly<Record<string, FlowValue>>
    const supplied = props.labels === undefined ? undefined : fields(props.labels, [], ['inputs', 'nodes', 'outputs'])
    const inputLabels = labels(supplied?.inputs, Object.keys(definition.inputSchema))
    const nodeLabels = labels(supplied?.nodes, definition.nodes.map(node => node.id))
    const outputLabels = labels(supplied?.outputs, Object.keys(definition.outputRefs))
    const normalized: FlowSimulationSpec = Object.freeze({
      component: 'flow_simulation', version: 1, props: Object.freeze({
        title, ...(subtitle === undefined ? {} : { subtitle }), definition, inputs,
        ...(supplied === undefined ? {} : { labels: Object.freeze({
          ...(inputLabels === undefined ? {} : { inputs: inputLabels }),
          ...(nodeLabels === undefined ? {} : { nodes: nodeLabels }),
          ...(outputLabels === undefined ? {} : { outputs: outputLabels }),
        }) }),
      }),
    })
    return withinFlowPreviewBudget(JSON.stringify(normalized)) ? normalized : null
  } catch { return null }
}

/**
 * Reject oversized serialized Flow previews before JSON.parse.
 * @param source - Serialized preview text.
 * @returns Whether the preview fits the UTF-8 byte budget.
 */
export function withinFlowPreviewBudget(source: string): boolean {
  return source.length <= MAX_FLOW_PREVIEW_BYTES && new TextEncoder().encode(source).byteLength <= MAX_FLOW_PREVIEW_BYTES
}

/** Lexically identify the top-level Flow component without decoding the entire
 * JSON payload. Only short JSON string tokens are decoded: escaped property
 * names and component values are recognized, while nested examples are not.
 * Ambiguous prefixes are hidden only while streaming; ordinary JSON remains
 * ordinary Markdown once the component can be distinguished.
 */
export type FlowJsonMarker = 'none' | 'flow' | 'partial' | 'ambiguous' | 'duplicate'

interface StringToken { readonly end: number; readonly closed: boolean }
function stringToken(source: string, start: number): StringToken {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') { i++; continue }
    if (source[i] === '"') return { end: i + 1, closed: true }
  }
  return { end: source.length, closed: false }
}
function smallString(source: string, start: number, token: StringToken): string | undefined {
  // The UTF-16 representation of either expected marker is <= 96 characters,
  // even if every character uses a Unicode escape. Never allocate large tokens.
  if (token.end - start > 128) return undefined
  let quoted = source.slice(start, token.end)
  if (!token.closed) {
    quoted = quoted.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/u, '') + '"'
  }
  try {
    const parsed: unknown = JSON.parse(quoted)
    return typeof parsed === 'string' ? parsed : undefined
  } catch { return undefined }
}
function spaces(source: string, start: number): number {
  let cursor = start
  while (cursor < source.length && /[ \t\r\n]/u.test(source[cursor] ?? '')) cursor++
  return cursor
}
/**
 * Classify a root object marker from serialized JSON, including an unfinished
 * stream. This is not a JSON validator, and does not admit any preview itself.
 * @param source - Serialized JSON or an incomplete prefix.
 * @returns The root marker classification, without validating or executing a preview.
 */
export function flowJsonMarker(source: string): FlowJsonMarker {
  let cursor = spaces(source, 0)
  if (source[cursor] !== '{') return 'none'
  let depth = 1
  let keyExpected = true
  let found = false
  let componentCount = 0
  for (cursor++; cursor < source.length && depth > 0;) {
    const char = source[cursor]
    if (char === '"') {
      const start = cursor
      const token = stringToken(source, start)
      cursor = token.end
      if (depth !== 1 || !keyExpected) continue
      keyExpected = false
      const key = smallString(source, start, token)
      if (!token.closed) {
        if (found) break
        return key !== undefined && 'component'.startsWith(key) ? 'ambiguous' : 'none'
      }
      if (key !== 'component') continue
      componentCount++
      cursor = spaces(source, cursor)
      if (source[cursor] !== ':') {
        if (found) break
        return cursor === source.length ? 'ambiguous' : 'none'
      }
      cursor = spaces(source, cursor + 1)
      if (cursor === source.length && !found) return 'ambiguous'
      if (source[cursor] !== '"') continue
      const valueStart = cursor
      const valueToken = stringToken(source, valueStart)
      cursor = valueToken.end
      const value = smallString(source, valueStart, valueToken)
      if (valueToken.closed && value === 'flow_simulation') found = true
      else if (!valueToken.closed && !found && value !== undefined && 'flow_simulation'.startsWith(value)) {
        return value.startsWith('flow') ? 'partial' : 'ambiguous'
      }
      continue
    }
    if (char === '{' || char === '[') depth++
    else if (char === '}' || char === ']') depth--
    else if (char === ',' && depth === 1) keyExpected = true
    cursor++
  }
  return found ? componentCount === 1 ? 'flow' : 'duplicate' : 'none'
}
