import type { ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { relayNativeOllamaChat } from '../src/local-model/ollama-native-chat.ts'

const encoder = new TextEncoder()
const request = { payload: {}, stream: true, model: 'synthetic-ollama', allowContinuation: false, promptChars: 0 }

function relay(chunks: readonly Uint8Array[]) {
  const upstream = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  }))
  const write = vi.fn<(chunk: string) => boolean>(() => true)
  const end = vi.fn<(chunk: string) => void>()
  const downstream = { setHeader: vi.fn(), write, end, headersSent: false } as unknown as ServerResponse
  const continueChat = vi.fn(async (): Promise<never> => { throw new Error('Unexpected continuation') })
  return { done: relayNativeOllamaChat(upstream, downstream, request, continueChat), write, end, continueChat }
}

it('accepts distinct Ollama frames in one transport read even when their combined size exceeds a frame limit', async () => {
  const large = 'x'.repeat(530_000)
  const first = JSON.stringify({ message: { content: 'Está ', thinking: large } })
  const second = JSON.stringify({ message: { content: 'listo.', thinking: large }, done: true, done_reason: 'stop' })
  const { done, write, end, continueChat } = relay([encoder.encode(first + '\n' + second + '\n')])
  await expect(done).resolves.toBeUndefined()
  const emitted = write.mock.calls.map(([chunk]) => chunk).join('')
  expect(emitted).toContain('"content":"Está "')
  expect(emitted).toContain('"content":"listo."')
  expect(emitted).not.toContain(large)
  expect(end).toHaveBeenCalledWith('data: [DONE]\n\n')
  expect(continueChat).not.toHaveBeenCalled()
})

it.each([false, true])('rejects a single oversized Ollama frame (separate transport reads: %s)', async (split) => {
  const first = '{"message":{"content":"' + 'x'.repeat(600_000)
  const second = 'x'.repeat(600_000) + '"},"done":true}\n'
  const { done, write, end } = relay(split ? [encoder.encode(first), encoder.encode(second)] : [encoder.encode(first + second)])
  await expect(done).rejects.toMatchObject({ code: 'oversized_ollama_event' })
  expect(write).not.toHaveBeenCalled()
  expect(end).not.toHaveBeenCalled()
})

it('keeps split UTF-8 text and parses a final frame without a trailing newline', async () => {
  const bytes = encoder.encode('\n' + JSON.stringify({ message: { content: 'Sí.' }, done: true }))
  const accent = bytes.indexOf(0xc3)
  expect(accent).toBeGreaterThan(0)
  const { done, write, end } = relay([bytes.slice(0, accent + 1), bytes.slice(accent + 1)])
  await expect(done).resolves.toBeUndefined()
  expect(write.mock.calls.map(([chunk]) => chunk).join('')).toContain('"content":"Sí."')
  expect(end).toHaveBeenCalledOnce()
})

it('does not treat an unexpected terminal marker as a successful local answer', async () => {
  const { done, write, end } = relay([encoder.encode('{"done":"true","message":{"content":"Unconfirmed."}}')])
  await expect(done).rejects.toMatchObject({ code: 'invalid_ollama_event' })
  expect(write).not.toHaveBeenCalled()
  expect(end).not.toHaveBeenCalled()
})

it('does not append content received after the actual terminal event', async () => {
  const first = JSON.stringify({ message: { content: 'Confirmed prefix.' }, done: true })
  const second = JSON.stringify({ message: { content: 'Not part of the answer.' } })
  const { done, write, end } = relay([encoder.encode(first + '\n'), encoder.encode(second + '\n')])
  await expect(done).rejects.toMatchObject({ code: 'invalid_ollama_event' })
  expect(write.mock.calls.map(([chunk]) => chunk).join('')).not.toContain('Not part of the answer.')
  expect(end).not.toHaveBeenCalled()
})
