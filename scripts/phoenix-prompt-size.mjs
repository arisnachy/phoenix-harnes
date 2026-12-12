#!/usr/bin/env node
/** Offline audit of actual captured desktop requests. Never print request text. */
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const MAX_BYTES = 16 * 1024 ** 2
const roles = new Set(['system', 'developer', 'user', 'assistant', 'tool'])
const encode = value => JSON.stringify(value)
const size = value => Buffer.byteLength(encode(value), 'utf8')

/** Count actual JSON component bytes, not provider-native token usage. */
export function inspectPrompt(request) {
  if (!request || typeof request !== 'object' || !Array.isArray(request.messages)
    || !request.messages.every(m => m && roles.has(m.role))
    || (request.tools !== undefined && !Array.isArray(request.tools))) {
    throw new Error('Expected a captured chat request with recognized message roles')
  }
  const counts = Object.fromEntries([...roles].map(role => [role, { count: 0, bytes: 0 }]))
  for (const message of request.messages) {
    counts[message.role].count++
    counts[message.role].bytes += size(message)
  }
  const system = counts.system.bytes + counts.developer.bytes
  const history = counts.user.bytes + counts.assistant.bytes + counts.tool.bytes
  const tools = size(request.tools ?? [])
  return {
    messageCount: request.messages.length, toolCount: request.tools?.length ?? 0,
    requestBytes: size(request), systemBytes: system, historyBytes: history, schemaBytes: tools,
    byRole: counts,
    // Byte-based approximation is deliberately labeled; native tokenizer
    // evidence remains the responsibility of cognitive-snapshot.mjs.
    roughInputTokens: Math.ceil((system + history + tools) / 4),
    estimateOnly: true,
  }
}

function commonBytes(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b)
  const end = Math.min(left.length, right.length)
  let i = 0
  while (i < end && left[i] === right[i]) i++
  return i
}

/** Compare individual serialized components without claiming native KV hits. */
export function comparePrompts(a, b) {
  inspectPrompt(a)
  inspectPrompt(b)
  const sys = request => encode(request.messages.filter(m => m.role === 'system' || m.role === 'developer'))
  const history = request => encode(request.messages.filter(m => m.role !== 'system' && m.role !== 'developer'))
  const tools = request => encode(request.tools ?? [])
  const compare = render => {
    const before = render(a), after = render(b)
    return { beforeBytes: Buffer.byteLength(before), afterBytes: Buffer.byteLength(after),
      commonPrefixBytes: commonBytes(before, after) }
  }
  return { system: compare(sys), history: compare(history), tools: compare(tools), nativeCacheHitVerified: false }
}

async function readCapture(path) {
  const info = await stat(path)
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Invalid or oversized request capture')
  const bytes = await readFile(path)
  if (bytes.length > MAX_BYTES) throw new Error('Request capture exceeds limit')
  return JSON.parse(bytes.toString('utf8'))
}

async function main() {
  const [first, second, extra] = process.argv.slice(2)
  if (!first || extra !== undefined) throw new Error('Usage: node scripts/phoenix-prompt-size.mjs request-a.json [request-b.json]')
  const a = await readCapture(first)
  const report = { first: inspectPrompt(a) }
  if (second !== undefined) {
    const b = await readCapture(second)
    report.second = inspectPrompt(b)
    report.comparison = comparePrompts(a, b)
  }
  console.log(JSON.stringify(report, null, 2))
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    // Malformed JSON errors may contain private prompt fragments.
    console.error('PHOENIX prompt-size failed. Supply valid private capture files (one or two, up to 16 MiB).')
    process.exitCode = 1
  })
}
