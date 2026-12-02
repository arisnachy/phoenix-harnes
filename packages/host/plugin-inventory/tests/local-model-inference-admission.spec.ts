import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createInferenceAdmission,
  LocalInferenceAdmissionError,
} from '../src/local-model/inference-admission.js'

const profile = (key: string, reservationBytes = 0) => ({ key, reservationBytes })
const memory = (freeBytes: number, totalBytes = freeBytes) => ({ freeBytes, totalBytes })

describe('local inference admission', () => {
  afterEach(() => vi.useRealTimers())

  it('grants requests in FIFO order and releases each reservation once', async () => {
    const admission = createInferenceAdmission({
      maxActive: 1,
      sampleMemory: () => memory(100),
      minFreeMemoryBytes: 0,
      reserveFraction: 0,
    })
    const first = await admission.acquire({ profile: profile('first'), signal: new AbortController().signal })
    const order: string[] = []
    const secondPromise = admission.acquire({ profile: profile('second'), signal: new AbortController().signal })
      .then((lease) => { order.push('second'); return lease })
    const thirdPromise = admission.acquire({ profile: profile('third'), signal: new AbortController().signal })
      .then((lease) => { order.push('third'); return lease })

    first.release()
    first.release()
    const second = await secondPromise
    expect(order).toEqual(['second'])
    second.release()
    const third = await thirdPromise
    expect(order).toEqual(['second', 'third'])
    third.release()
  })

  it('uses weighted reservations and refreshes RAM pressure after the active batch drains', async () => {
    const samples = [memory(100), memory(60)]
    const sampleMemory = vi.fn(() => samples.shift() ?? memory(60))
    const admission = createInferenceAdmission({
      maxActive: 3,
      sampleMemory,
      minFreeMemoryBytes: 20,
      reserveFraction: 0,
    })
    const large = await admission.acquire({ profile: profile('large', 50), signal: new AbortController().signal })
    let smallGranted = false
    const smallPromise = admission.acquire({ profile: profile('small', 40), signal: new AbortController().signal })
      .then((lease) => { smallGranted = true; return lease })
    await Promise.resolve()

    expect(smallGranted).toBe(false)
    expect(sampleMemory).toHaveBeenCalledTimes(1)
    large.release()
    const small = await smallPromise
    expect(smallGranted).toBe(true)
    expect(sampleMemory).toHaveBeenCalledTimes(2)
    small.release()
  })

  it('releases the reservation captured at admission even if the profile object changes later', async () => {
    const admission = createInferenceAdmission({
      maxActive: 2,
      sampleMemory: () => memory(100),
      minFreeMemoryBytes: 0,
      reserveFraction: 0,
    })
    const mutableProfile = { key: 'mutable', reservationBytes: 60 }
    const first = await admission.acquire({ profile: mutableProfile, signal: new AbortController().signal })
    const nextPromise = admission.acquire({ profile: profile('next', 50), signal: new AbortController().signal })

    mutableProfile.reservationBytes = 0
    first.release()
    const next = await nextPromise
    next.release()
  })

  it('allows zero-byte estimates while still enforcing the global free-memory floor', async () => {
    const safe = createInferenceAdmission({
      sampleMemory: () => memory(80, 100),
      minFreeMemoryBytes: 80,
      reserveFraction: 0,
    })
    const lease = await safe.acquire({ profile: profile('unknown-estimate', 0), signal: new AbortController().signal })
    lease.release()

    const pressured = createInferenceAdmission({
      sampleMemory: () => memory(79, 100),
      memoryRetryMs: 0,
      minFreeMemoryBytes: 80,
      reserveFraction: 0,
    })
    await expect(pressured.acquire({ profile: profile('unknown-estimate', 0), signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'memory-pressure' })

    const highMemory = createInferenceAdmission({ sampleMemory: () => memory(2 * 1024 ** 3, 32 * 1024 ** 3) })
    const highMemoryLease = await highMemory.acquire({ profile: profile('high-memory', 0), signal: new AbortController().signal })
    highMemoryLease.release()
  })

  it('does not bypass an oversized FIFO head and rejects it before admitting the next request', async () => {
    const admission = createInferenceAdmission({
      maxActive: 2,
      sampleMemory: () => memory(50),
      memoryRetryMs: 0,
      minFreeMemoryBytes: 0,
      reserveFraction: 0,
    })
    const occupying = await admission.acquire({ profile: profile('occupying', 10), signal: new AbortController().signal })
    const oversizedPromise = admission.acquire({ profile: profile('oversized', 60), signal: new AbortController().signal })
    const smallPromise = admission.acquire({ profile: profile('small', 10), signal: new AbortController().signal })

    occupying.release()
    await expect(oversizedPromise).rejects.toMatchObject({ code: 'memory-pressure' })
    const small = await smallPromise
    small.release()
  })

  it('bounds the waiting queue and reports queue saturation with a typed error', async () => {
    const admission = createInferenceAdmission({
      maxActive: 1,
      maxWaiting: 1,
      sampleMemory: () => memory(100),
      minFreeMemoryBytes: 0,
      reserveFraction: 0,
    })
    const active = await admission.acquire({ profile: profile('active'), signal: new AbortController().signal })
    const waiting = admission.acquire({ profile: profile('waiting'), signal: new AbortController().signal })

    await expect(admission.acquire({ profile: profile('overflow'), signal: new AbortController().signal }))
      .rejects.toBeInstanceOf(LocalInferenceAdmissionError)
    await expect(admission.acquire({ profile: profile('overflow-2'), signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'queue-full' })
    active.release()
    const admitted = await waiting
    admitted.release()
  })

  it('expires a waiter with a typed timeout and removes it from the queue', async () => {
    vi.useFakeTimers()
    const admission = createInferenceAdmission({
      sampleMemory: () => memory(100),
      minFreeMemoryBytes: 0,
      reserveFraction: 0,
      queueTimeoutMs: 100,
    })
    const active = await admission.acquire({ profile: profile('active'), signal: new AbortController().signal })
    const waiting = admission.acquire({ profile: profile('waiting'), signal: new AbortController().signal })
    const failure = expect(waiting).rejects.toMatchObject({ code: 'wait-timeout' })

    await vi.advanceTimersByTimeAsync(100)
    await failure
    active.release()
    const next = await admission.acquire({ profile: profile('next'), signal: new AbortController().signal })
    next.release()
  })

  it('removes an aborted waiter and reports a typed cancellation error', async () => {
    const admission = createInferenceAdmission({
      sampleMemory: () => memory(100),
      minFreeMemoryBytes: 0,
      reserveFraction: 0,
    })
    const active = await admission.acquire({ profile: profile('active'), signal: new AbortController().signal })
    const controller = new AbortController()
    const waiting = admission.acquire({ profile: profile('cancelled'), signal: controller.signal })
    controller.abort()

    await expect(waiting).rejects.toMatchObject({ code: 'aborted' })
    active.release()
    const next = await admission.acquire({ profile: profile('next'), signal: new AbortController().signal })
    next.release()
  })

  it('rejects an already-aborted request without consuming an active slot', async () => {
    const admission = createInferenceAdmission({
      sampleMemory: () => memory(100),
      minFreeMemoryBytes: 0,
      reserveFraction: 0,
    })
    const controller = new AbortController()
    controller.abort()

    await expect(admission.acquire({ profile: profile('cancelled'), signal: controller.signal }))
      .rejects.toMatchObject({ code: 'aborted' })
    const lease = await admission.acquire({ profile: profile('next'), signal: new AbortController().signal })
    lease.release()
  })
  it('automatically admits the original request after transient host pressure clears', async () => {
    vi.useFakeTimers()
    let free = 10
    const sampleMemory = vi.fn(() => memory(free, 100))
    const admission = createInferenceAdmission({
      sampleMemory, minFreeMemoryBytes: 20, reserveFraction: 0,
      memoryRetryMs: 50, queueTimeoutMs: 500,
    })
    let admitted = false
    const pending = admission.acquire({ profile: profile('resident', 5), signal: new AbortController().signal })
      .then(lease => { admitted = true; return lease })
    await vi.advanceTimersByTimeAsync(100)
    expect(admitted).toBe(false)
    expect(sampleMemory).toHaveBeenCalledTimes(3)
    free = 30
    await vi.advanceTimersByTimeAsync(50)
    const lease = await pending
    expect(admitted).toBe(true)
    lease.release()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves the memory floor and reports persistent pressure after the original deadline', async () => {
    vi.useFakeTimers()
    const admission = createInferenceAdmission({
      sampleMemory: () => memory(10, 100), minFreeMemoryBytes: 20, reserveFraction: 0,
      memoryRetryMs: 25, queueTimeoutMs: 100,
    })
    const pending = admission.acquire({ profile: profile('blocked', 5), signal: new AbortController().signal })
    const failure = expect(pending).rejects.toMatchObject({ code: 'memory-pressure' })
    await vi.advanceTimersByTimeAsync(100)
    await failure
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels recovery without leaking timers or reservations', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    let free = 10
    const admission = createInferenceAdmission({
      sampleMemory: () => memory(free, 100), minFreeMemoryBytes: 20, reserveFraction: 0,
      memoryRetryMs: 25, queueTimeoutMs: 100,
    })
    const pending = admission.acquire({ profile: profile('cancelled'), signal: controller.signal })
    const failure = expect(pending).rejects.toMatchObject({ code: 'aborted' })
    controller.abort()
    await failure
    expect(vi.getTimerCount()).toBe(0)
    free = 50
    const lease = await admission.acquire({ profile: profile('next'), signal: new AbortController().signal })
    lease.release()
  })

  it('fails closed on inconsistent memory measurements and recovers on valid evidence', async () => {
    vi.useFakeTimers()
    let free = 101
    const admission = createInferenceAdmission({
      sampleMemory: () => memory(free, 100), minFreeMemoryBytes: 20, reserveFraction: 0,
      memoryRetryMs: 25, queueTimeoutMs: 100,
    })
    let admitted = false
    const pending = admission.acquire({ profile: profile('next'), signal: new AbortController().signal })
      .then(lease => { admitted = true; return lease })
    await vi.advanceTimersByTimeAsync(25)
    expect(admitted).toBe(false)
    free = 40
    await vi.advanceTimersByTimeAsync(25)
    const lease = await pending
    lease.release()
  })

})
