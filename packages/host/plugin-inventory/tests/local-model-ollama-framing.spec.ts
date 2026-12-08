import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { forgetNativePromptCalibration, getNativeLocalMetrics, relayNativeOllamaChat } from '../src/local-model/ollama-native-chat.ts'

const encoder = new TextEncoder()
const request = { payload: {}, stream: true, model: 'synthetic-ollama', allowContinuation: false, promptChars: 0 }

function relay(chunks: readonly Uint8Array[], model = request.model) {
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
  return { done: relayNativeOllamaChat(upstream, downstream, { ...request, model }, continueChat), write, end, continueChat }
}

it('shares numeric samples across exact latest aliases without crossing model tags', async () => {
  const frame = encoder.encode(JSON.stringify({ message: { content: 'Respuesta' }, done: true, eval_count: 3 }) + '\n')
  await relay([frame], 'Sample-A').done
  expect(getNativeLocalMetrics('sample-a:latest')).toMatchObject({ outputTokens: 3 })
  expect(getNativeLocalMetrics('sample-a:q4')).toBeUndefined()
})

it('forgets prior timings when a confirmed model replacement forgets its calibration', async () => {
  const frame = encoder.encode(JSON.stringify({ message: { content: 'Respuesta' }, done: true, eval_count: 3 }) + '\n')
  await relay([frame], 'sample-b:latest').done
  await relay([frame], 'sample-c:latest').done
  expect(getNativeLocalMetrics('sample-b:latest')).toMatchObject({ outputTokens: 3 })
  forgetNativePromptCalibration('SAMPLE-B')
  expect(getNativeLocalMetrics('sample-b:latest')).toBeUndefined()
  expect(getNativeLocalMetrics('sample-c:latest')).toMatchObject({ outputTokens: 3 })
})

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

it.each([false, true])('stops reading Ollama while the client is backed up (cancels: %s)', async (cancelWhileWaiting) => {
  const abort = new AbortController()
  const cancel = vi.fn()
  const frames = [
    { message: { content: 'Primera parte.' } },
    { message: { content: ' Segunda parte.' }, done: true, done_reason: 'stop' },
  ]
  let index = 0
  const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
    const frame = frames[index++]
    if (frame === undefined) controller.close()
    else controller.enqueue(encoder.encode(JSON.stringify(frame) + '\n'))
  })
  const upstream = new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }))
  const emitter = new EventEmitter()
  const write = vi.fn((_chunk: string) => false)
  const end = vi.fn()
  let blocked = true
  const downstream = Object.assign(emitter, { setHeader: vi.fn(), write, end, headersSent: false })
  Object.defineProperty(downstream, 'writableNeedDrain', { get: () => blocked })
  const unexpectedContinuation = async (): Promise<never> => { throw new Error('Unexpected continuation') }
  const done = relayNativeOllamaChat(upstream, downstream as unknown as ServerResponse,
    request, unexpectedContinuation, undefined, abort.signal)
  const observed = done.then(() => undefined, (error: unknown) => error)
  try {
    await vi.waitFor(() => { expect(write).toHaveBeenCalledTimes(2) })
    expect(pull).toHaveBeenCalledOnce()
    expect(end).not.toHaveBeenCalled()
    if (cancelWhileWaiting) {
      abort.abort()
      expect(await observed).toMatchObject({ name: 'AbortError' })
      expect(cancel).toHaveBeenCalledOnce()
      expect(end).not.toHaveBeenCalled()
    } else {
      blocked = false
      downstream.emit('drain')
      await expect(done).resolves.toBeUndefined()
      expect(write.mock.calls.map(([chunk]) => chunk).join('')).toContain('Segunda parte.')
      expect(end).toHaveBeenCalledWith('data: [DONE]\n\n')
    }
    expect(downstream.listenerCount('drain')).toBe(0)
  } finally {
    abort.abort()
    await observed
  }
})

it.each([true, false])('keeps the first answer when continuation would exceed the loaded context (stream: %s)', async (stream) => {
  const prefix = 'Parte comprobada. ' + 'abcd '.repeat(180)
  const frame = { message: { content: prefix }, done: true, done_reason: 'length', prompt_eval_count: 2700, eval_count: 768 }
  const upstream = new Response(JSON.stringify(frame) + '\n')
  const write = vi.fn((_chunk: string) => true)
  const end = vi.fn((_chunk: string) => {})
  const downstream = { setHeader: vi.fn(), write, end, headersSent: false } as unknown as ServerResponse
  const continueChat = vi.fn(async () => new Response(null, { status: 400 }))
  await relayNativeOllamaChat(upstream, downstream, {
    ...request, stream, allowContinuation: true, promptChars: 90,
    payload: { messages: [{ role: 'user', content: 'Pregunta' }], options: { num_ctx: 4096, num_predict: 768 } },
  }, continueChat)
  const response = [...write.mock.calls, ...end.mock.calls].map(([chunk]) => chunk).join('')
  expect(response).toContain('Parte comprobada.')
  expect(response).toContain('"finish_reason":"length"')
  expect(continueChat).not.toHaveBeenCalled()
})

it('preserves the Ollama HTTP rejection if reading its optional error detail fails', async () => {
  let first = true
  const upstream = new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (first) {
        first = false
        controller.enqueue(encoder.encode('Invalid context option'))
      } else {
        controller.error(new Error('connection reset while reading error body'))
      }
    },
  }, { highWaterMark: 0 }), { status: 400 })
  const downstream = { setHeader: vi.fn(), write: vi.fn(), end: vi.fn() } as unknown as ServerResponse
  const continueChat = vi.fn(async () => new Response(null))
  await expect(relayNativeOllamaChat(upstream, downstream, request, continueChat))
    .rejects.toMatchObject({ statusCode: 400, code: 'ollama_native_chat_error',
      message: 'Ollama rechazó la solicitud (HTTP 400): Invalid context option' })
  expect(continueChat).not.toHaveBeenCalled()
})

it('reports a bodyless Ollama rejection without assuming a memory or context limit', async () => {
  const downstream = { setHeader: vi.fn(), write: vi.fn(), end: vi.fn() } as unknown as ServerResponse
  const continueChat = vi.fn(async () => new Response(null))
  await expect(relayNativeOllamaChat(new Response(null, { status: 400 }), downstream, request, continueChat))
    .rejects.toMatchObject({ statusCode: 400, code: 'ollama_native_chat_error',
      message: 'Ollama rechazó la solicitud (HTTP 400): el motor no dio detalles.' })
  expect(continueChat).not.toHaveBeenCalled()
})

it('keeps caller cancellation authoritative while reading an Ollama rejection', async () => {
  const controller = new AbortController()
  const upstream = new Response(new ReadableStream<Uint8Array>({
    pull(stream) {
      controller.abort()
      stream.error(new Error('body interrupted'))
    },
  }, { highWaterMark: 0 }), { status: 400 })
  const downstream = { setHeader: vi.fn(), write: vi.fn(), end: vi.fn() } as unknown as ServerResponse
  const continueChat = vi.fn(async () => new Response(null))
  await expect(relayNativeOllamaChat(upstream, downstream, request, continueChat, undefined, controller.signal))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(continueChat).not.toHaveBeenCalled()
})
