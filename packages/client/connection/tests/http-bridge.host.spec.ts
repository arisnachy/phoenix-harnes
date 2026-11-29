import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { bridge, HttpBodyBudget } from '../src/http-bridge.ts'

describe('adaptive HTTP body budget', () => {
  it('recognizes installed RAM and changes admission with available memory', () => {
    const GiB = 1024 ** 3
    let total = 8 * GiB
    let free = 5 * GiB
    const budget = new HttpBodyBudget(() => ({ total, free }))
    expect(budget.acquire(GiB)).toBe(true)
    expect(budget.acquire(GiB)).toBe(false)
    total = 64 * GiB
    free = 32 * GiB
    expect(budget.acquire(GiB)).toBe(true)
    free = GiB
    expect(budget.acquire(1)).toBe(false)
    budget.release(2 * GiB)
    free = 32 * GiB
    expect(budget.acquire(8 * GiB)).toBe(true)
  })
})

describe('HTTP bridge abort', () => {
  it('destroys a declared-oversize request instead of draining it', async () => {
    const destroyed: true[] = []
    const request = Readable.from([]) as unknown as IncomingMessage
    Object.assign(request, {
      url: '/api/session.prompt',
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '999999' },
      destroy: () => { destroyed.push(true) },
    })
    let status: number | undefined
    let headers: unknown
    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      writeHead(code: number, values?: unknown) { status = code; headers = values; return this },
      write() { return true },
      end(this: { writableEnded: boolean }) { this.writableEnded = true; return this },
    }) as unknown as ServerResponse

    await bridge(request, response, {
      fetch: () => { throw new Error('a rejected request must never reach the handler') },
    }, 1000)
    // The socket must not stay parked draining a body the client can trickle
    // at will after the rejection — same discipline as the chunked overrun.
    expect(status).toBe(413)
    expect(headers).toMatchObject({ connection: 'close' })
    expect(destroyed).toHaveLength(1)
  })

  it('aborts a pending native picker request when the browser disconnects', async () => {
    const body = JSON.stringify({
      type: 'client-request', rpcId: 'picker-1', method: 'host.pickDirectory', payload: {},
    })
    const request = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage
    Object.assign(request, {
      url: '/api/host.pickDirectory',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    })

    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      writeHead() { return this },
      write() { return true },
      end() { this.writableEnded = true; return this },
    }) as unknown as ServerResponse

    let resolveStarted!: () => void
    const started = new Promise<void>((resolve) => { resolveStarted = resolve })
    let carrierSignal: AbortSignal | undefined
    const pending = bridge(request, response, {
      fetch: async (input) => {
        const fetchRequest = input
        carrierSignal = fetchRequest.signal
        resolveStarted()
        if (!fetchRequest.signal.aborted) {
          await new Promise<void>((resolve) => {
            fetchRequest.signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        }
        return Response.json({ aborted: fetchRequest.signal.aborted })
      },
    }, Number.MAX_SAFE_INTEGER)
    await started
    response.emit('close')
    await pending
    expect(carrierSignal?.aborted).toBe(true)
  })

  it('cancels a stalled response stream when its client disconnects', async () => {
    const request = Readable.from([]) as unknown as IncomingMessage
    Object.assign(request, { url: '/api/events', method: 'GET', headers: {} })
    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      writeHead() { return this },
      write() { return true },
      end() { this.writableEnded = true; return this },
    }) as unknown as ServerResponse
    let started!: () => void
    const reading = new Promise<void>(resolve => { started = resolve })
    let cancelled = false
    const pending = bridge(request, response, {
      fetch: async () => new Response(new ReadableStream<Uint8Array>({
        pull() { started(); return new Promise<void>(() => {}) },
        cancel() { cancelled = true },
      })),
    })
    await reading
    response.emit('close')
    await pending
    expect(cancelled).toBe(true)
    expect(response.writableEnded).toBe(false)
  })

  it('releases a backpressured response when its client disconnects', async () => {
    const request = Readable.from([]) as unknown as IncomingMessage
    Object.assign(request, { url: '/api/events', method: 'GET', headers: {} })
    let written!: () => void
    const writing = new Promise<void>(resolve => { written = resolve })
    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      writeHead() { return this },
      write() { written(); return false },
      end() { this.writableEnded = true; return this },
    }) as unknown as ServerResponse
    let cancelled = false
    const pending = bridge(request, response, {
      fetch: async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array([1])) },
        cancel() { cancelled = true },
      })),
    })
    await writing
    response.emit('close')
    await pending
    expect(cancelled).toBe(true)
    expect(response.listenerCount('drain')).toBe(0)
  })
})
