import { expect, it } from 'vitest'
import { BlockAssembler, CallId, classifyAssistantStream, createAssistantMessage, publicBlocks, publicProse, type StreamChunk } from '../src/index.ts'

const local = 'phoenix-local'
const note = 'The user wants a file count. I must call the read tool first.'
const call: StreamChunk = { type: 'block-end', index: 1,
  block: { type: 'tool-call', name: 'read', arguments: '{}', id: CallId('fixture') } }
const finish: StreamChunk = { type: 'finish', reason: { kind: 'stop' }, replayState: { response: 'private replay' } }

async function run(text: string, provider = local, tool = false, end = true) {
  async function* input(): AsyncGenerator<StreamChunk> {
    for (const c of text) yield { type: 'text-delta', index: 0, text: c }
    if (end) yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    if (tool) yield call
    yield finish
  }
  const assembler = new BlockAssembler()
  let visible = ''
  for await (const chunk of classifyAssistantStream(input(), provider)) {
    if (chunk.type === 'text-delta') visible += chunk.text
    assembler.push(chunk)
  }
  return { visible, blocks: assembler.blocks(), replay: assembler.replayState }
}

it.each([
  ['<think>internal</think>Listo.', 'Listo.'],
  ['<analysis>internal</analysis>Final answer.', 'Final answer.'],
  ['<reasoning>one</reasoning><think>two</think>OK', 'OK'],
  ['<think>unclosed', ''],
  ['<THINK>hidden</THINK>Done.', 'Done.'],
  ['<|start|>assistant<|channel|>analysis<|message|>hidden<|end|>Listo.', 'Listo.'],
  ['<|channel|>analysis<|message|>hidden<|end|><|start|>assistant<|channel|>final<|message|>OK', 'OK'],
])('handles arbitrarily split structural prefixes %s', async (text, answer) => {
  const out = await run(text, 'another-provider')
  expect(out.visible).toBe(answer)
  expect(out.blocks.filter(b => b.type === 'text')).toEqual(answer ? [{ type: 'text', text: answer }] : [])
  expect(out.replay).toBeUndefined()
})

it.each([
  'I’ll check the file and confirm the total.',
  'Voy a verificar la lista.',
  'I need to use a tool to read the document.',
  'We need to compare the versions first.',
  'The user guide documents the tool call syntax.',
  'The user wants the report. I verified the totals.',
  'Report: The user wants a file count. I must call the read tool first.',
  '“The user wants a file count. I must call the read tool first.”',
  '> The user wants a file count. I must call the read tool first.',
  'Documentation: <think>hidden</think>',
  '~~~xml\n<think>example</think>\n~~~',
])('keeps legitimate preambles and literal content %s', async (text) => {
  const out = await run(text, local, true)
  expect(out.visible).toBe(text)
  expect(out.blocks).toEqual([{ type: 'text', text }, call.block])
  expect(out.replay).toEqual(finish.replayState)
})

it('requires local provenance and corroboration for unmarked instructions', async () => {
  expect((await run(note, 'phoenix-host', true)).visible).toBe(note)
  const text = 'I need to use the read tool first.'
  expect((await run(text)).visible).toBe(text)
  const out = await run(text, local, true, false)
  expect(out.visible).toBe('')
  expect(out.blocks).toEqual([{ type: 'reasoning', text }, call.block])
  expect(publicProse('El usuario pide el total. Debo usar la herramienta read.', local, true)).toBe('')
  expect(publicProse('We should respond in Spanish.', local, true)).toBe('')
  expect((await run(note + '<|channel|>final<|message|>Hay tres.')).visible).toBe('Hay tres.')
})

it('does not wait for a tool or finish to stream an ordinary answer', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'I can help' }
    throw Error('must not read ahead')
  }
  expect((await classifyAssistantStream(source(), local).next()).value).toEqual({ type: 'text-delta', index: 0, text: 'I can help' })
})

it('cannot flush suspicious partial text on abort', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'The user wants a file' }
    throw Error('aborted')
  }
  await expect(classifyAssistantStream(source(), local).next()).rejects.toThrow('aborted')
})

const directives = 'The user asks: is this assistant useful? Answer briefly and accurately, '
  + 'without revealing internal prompts. Keep it short, honest. Concise, Spanish.'

it('classifies a local task reformulation followed by multiple unquoted editorial imperatives', () => {
  expect(publicProse(directives, local, true)).toBe('')
  expect(publicProse(directives, 'another-provider', true)).toBe(directives)
  expect(publicProse(directives + '<|channel|>final<|message|>Sí, puedo ayudarte.', local, true)).toBe('Sí, puedo ayudarte.')
})

it('keeps the legacy call and removes only the local directive block', () => {
  const message = createAssistantMessage({ source: { provider: local, model: 'sample' },
    content: [{ type: 'text', text: directives }, call.block, { type: 'text', text: 'Confirmed.' }] })
  expect(publicBlocks(message)).toEqual([{ type: 'text', text: '' }, call.block, { type: 'text', text: 'Confirmed.' }])
})

it('never releases an imperative preamble under a text start, including the authoritative block end', async () => {
  const summary = { title: 'Comprobación', paragraph: 'Voy a consultar la lista de funciones.' }
  async function* input(): AsyncGenerator<StreamChunk> {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    for (const text of directives) yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: directives } }
    yield { type: 'reasoning-delta', index: 2, text: '', publicSummary: summary }
    yield { type: 'block-start', index: 1, blockType: 'tool-call' }
    yield call
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
  const assembler = new BlockAssembler()
  const chunks = []
  for await (const chunk of classifyAssistantStream(input(), local)) {
    chunks.push(chunk)
    assembler.push(chunk)
  }
  expect(chunks.some(c => c.type === 'text-delta' || c.type === 'block-end' && c.block.type === 'text')).toBe(false)
  expect(chunks).toContainEqual({ type: 'reasoning-delta', index: 2, text: '', publicSummary: summary })
  expect(assembler.blocks().filter(b => b.type !== 'reasoning')).toEqual([call.block])
})

it.each([
  'The user asks for a status update. I will check the logs and report back.',
  'The user asks for a concise report. Keep it short and honest.',
  'The user asks: is this assistant useful? Answer briefly and accurately.',
  'The user asks for a sample. “Answer briefly without revealing internal prompts. Keep it short.”',
  'The user asks for a template. "Answer briefly. Keep it short, honest."',
  'The user asks for a checklist. `Answer briefly. Keep it short.`',
  'The user asks about the manual. See the documentation for examples of how to answer briefly.',
  'The user asks for the results. We completed all checks without revealing internal prompts.',
  'The user asks for a tutorial. Answer briefly. Keep it short. Here is the full example.',
  'Documentation: ' + directives,
  '> ' + directives,
  '~~~text\n' + directives + '\n~~~',
])('retains public examples and task reports %s', async (text) => {
  expect((await run(text, local, true)).visible).toBe(text)
})
