import { createHash } from 'node:crypto'
import { snapshotJsonValue } from '@phoenix-ai/dsh-session'
import { z } from 'zod'

type JsonObject = Record<string, unknown>

/** One offered tool with a schema accepted by the constrained local path. */
export interface OllamaFallbackTool {
  name: string
  description: string
  parameters: JsonObject
  validator: ReturnType<typeof z.fromJSONSchema>
}

/** In-process state for one bounded, constrained Ollama response. */
export interface OllamaToolFallback {
  tools: OllamaFallbackTool[]
  format: JsonObject
  systemInstruction: string
}

/** Strictly decoded response envelope from a non-native tool model. */
export type OllamaFallbackReply =
  | { kind: 'final'; text: string }
  | { kind: 'tools'; calls: Array<{ name: string; arguments: JsonObject }> }

const MAX_TOOLS = 64
const MAX_SCHEMA_BYTES = 64 * 1024
const MAX_ARGUMENT_BYTES = 16 * 1024
const MAX_RESPONSE_BYTES = 64 * 1024
const MAX_CALLS = 4
// Only pure schema validators are reusable. Tool names, descriptions, current
// authorization, call results and conversation content are never cached here.
const MAX_VALIDATORS = 64
const VALIDATOR_TTL_MS = 60_000
const compiledValidators = new Map<string, { at: number; validator: ReturnType<typeof z.fromJSONSchema> }>()

function compileValidator(parameters: JsonObject): ReturnType<typeof z.fromJSONSchema> {
  const key = createHash('sha256').update(JSON.stringify(parameters)).digest('hex')
  const now = Date.now()
  const cached = compiledValidators.get(key)
  if (cached !== undefined && now >= cached.at && now - cached.at < VALIDATOR_TTL_MS) return cached.validator
  // Compile from a detached snapshot so later mutation of an offered schema
  // cannot modify a validator already reused by another request.
  const validator = z.fromJSONSchema(structuredClone(parameters))
  compiledValidators.delete(key)
  compiledValidators.set(key, { at: now, validator })
  if (compiledValidators.size > MAX_VALIDATORS) {
    const oldest = compiledValidators.keys().next().value
    if (oldest !== undefined) compiledValidators.delete(oldest)
  }
  return validator
}
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/u
const annotations = new Set(['$schema', '$id', 'title', 'description', 'default', 'examples'])
const schemaKeywords = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'oneOf', 'anyOf', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems',
  'minProperties', 'maxProperties', 'uniqueItems',
])

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

function onlyKeys(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key))
}

/** Fail closed when Zod's JSON Schema converter would ignore a keyword. */
function eligibleSchema(value: unknown, depth = 0): value is JsonObject {
  const schema = object(value)
  if (schema === undefined || depth > 12 || !onlyKeys(schema, [...annotations, ...schemaKeywords])) return false
  const type = schema['type']
  if (type !== 'object' && type !== 'array' && type !== 'string' && type !== 'number'
    && type !== 'integer' && type !== 'boolean' && type !== 'null') return false
  if (schema['properties'] !== undefined) {
    const properties = object(schema['properties'])
    if (properties === undefined || Object.keys(properties).length > 128
      || !Object.values(properties).every(item => eligibleSchema(item, depth + 1))) return false
  }
  if (schema['required'] !== undefined && (!Array.isArray(schema['required'])
    || schema['required'].length > 128 || schema['required'].some(item => typeof item !== 'string'))) return false
  if (schema['additionalProperties'] !== undefined && typeof schema['additionalProperties'] !== 'boolean') return false
  if (schema['items'] !== undefined && !eligibleSchema(schema['items'], depth + 1)) return false
  if (schema['enum'] !== undefined && (!Array.isArray(schema['enum']) || schema['enum'].length > 128)) return false
  for (const key of ['oneOf', 'anyOf']) {
    const branches = schema[key]
    if (branches !== undefined && (!Array.isArray(branches) || branches.length === 0 || branches.length > 8
      || !branches.every(item => eligibleSchema(item, depth + 1)))) return false
  }
  for (const key of ['minimum', 'maximum']) {
    const value = schema[key]
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) return false
  }
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties']) {
    const value = schema[key]
    if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) return false
  }
  if (schema['uniqueItems'] !== undefined && typeof schema['uniqueItems'] !== 'boolean') return false
  return true
}

/**
 * Build a bounded Ollama JSON Schema from safe tools offered in this request.
 * Unsupported schemas are excluded individually; no safe tools returns undefined.
 * @param value - OpenAI-compatible function tools from the current request.
 * @returns The constrained response contract or undefined if no tool is eligible.
 */
export function createOllamaToolFallback(value: unknown): OllamaToolFallback | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TOOLS) return undefined
  let encoded: string
  try { encoded = JSON.stringify(value) } catch { return undefined }
  if (Buffer.byteLength(encoded, 'utf8') > MAX_SCHEMA_BYTES) return undefined
  const tools: OllamaFallbackTool[] = []
  const names = new Set<string>()
  for (const item of value) {
    const entry = object(item)
    const fn = object(entry?.['function'])
    const parameters = object(fn?.['parameters'])
    if (entry?.['type'] !== 'function' || typeof fn?.['name'] !== 'string' || !NAME.test(fn['name'])
      || names.has(fn['name']) || parameters?.['type'] !== 'object' || !eligibleSchema(parameters)
      || object(snapshotJsonValue(parameters)) === undefined) continue
    try {
      const validator = compileValidator(parameters)
      tools.push({
        name: fn['name'],
        description: typeof fn['description'] === 'string' ? fn['description'].slice(0, 2_000) : '',
        parameters,
        validator,
      })
      names.add(fn['name'])
    } catch {
      // A converter rejection excludes only this tool from the safe subset.
    }
  }
  if (tools.length === 0) return undefined
  const format: JsonObject = {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['final', 'tools'] },
      text: { type: 'string' },
      calls: {
        type: 'array', maxItems: MAX_CALLS,
        items: { anyOf: tools.map(tool => ({
          type: 'object',
          properties: {
            name: { type: 'string', enum: [tool.name] },
            arguments: tool.parameters,
          },
          required: ['name', 'arguments'], additionalProperties: false,
        })) },
      },
    },
    required: ['kind'], additionalProperties: false,
  }
  const available = tools.map(({ name, description, parameters }) => ({ name, description, parameters }))
  const systemInstruction = 'Return exactly one complete JSON object. For an answer use '
    + '{"kind":"final","text":"..."}. To request tools use '
    + '{"kind":"tools","calls":[{"name":"exact offered name","arguments":{...}}]}. '
    + 'Use only the tools and argument schemas listed here. Do not claim a tool ran before the host returns its result. '
    + 'No markdown or text outside the JSON object. Available tools: ' + JSON.stringify(available)
  return { tools, format, systemInstruction }
}

/**
 * Parse and validate the complete response before it reaches Phoenix's dispatcher.
 * @param text - Complete assistant content, before streaming output to the caller.
 * @param fallback - Exact eligible tools offered for this request.
 * @returns A final answer or validated tool-call request; malformed output returns undefined.
 */
export function parseOllamaToolFallback(text: string, fallback: OllamaToolFallback): OllamaFallbackReply | undefined {
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) return undefined
  let decoded: unknown
  try { decoded = JSON.parse(text) as unknown } catch { return undefined }
  const envelope = object(decoded)
  if (envelope === undefined) return undefined
  if (envelope['kind'] === 'final') {
    return onlyKeys(envelope, ['kind', 'text']) && typeof envelope['text'] === 'string'
      && envelope['text'].trim().length > 0
      ? { kind: 'final', text: envelope['text'] }
      : undefined
  }
  if (envelope['kind'] !== 'tools' || !onlyKeys(envelope, ['kind', 'calls'])
    || !Array.isArray(envelope['calls']) || envelope['calls'].length === 0 || envelope['calls'].length > MAX_CALLS) return undefined
  const byName = new Map(fallback.tools.map(tool => [tool.name, tool]))
  const calls: Array<{ name: string; arguments: JsonObject }> = []
  for (const raw of envelope['calls']) {
    const call = object(raw)
    if (call === undefined || !onlyKeys(call, ['name', 'arguments']) || typeof call['name'] !== 'string') return undefined
    const tool = byName.get(call['name'])
    const args = object(call['arguments'])
    if (tool === undefined || args === undefined || Buffer.byteLength(JSON.stringify(args), 'utf8') > MAX_ARGUMENT_BYTES
      || object(snapshotJsonValue(args)) === undefined || !tool.validator.safeParse(args).success) return undefined
    calls.push({ name: tool.name, arguments: args })
  }
  return { kind: 'tools', calls }
}
