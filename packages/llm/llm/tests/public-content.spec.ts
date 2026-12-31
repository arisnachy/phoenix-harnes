import { expect, it } from 'vitest'
import { BlockAssembler, CallId, classifyAssistantStream, publicProse, type StreamChunk } from '../src/index.ts'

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
