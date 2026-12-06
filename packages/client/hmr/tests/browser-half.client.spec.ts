// @vitest-environment jsdom
import { Context } from '@phoenix-ai/cordis'
import type { Loader } from '@phoenix-ai/cordis-plugin-loader'
import type { ClientModuleLoader } from '@phoenix-ai/dsh-client-modules/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { EVENTS_ENDPOINT } from '../src/events.ts'

class FixtureEventSource extends EventTarget {
  static latest: FixtureEventSource | undefined
  readonly close = vi.fn()
  constructor(readonly url: string) {
    super()
    FixtureEventSource.latest = this
  }
  deliver(frame: object): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
  }
}

afterEach(() => {
  FixtureEventSource.latest = undefined
  vi.unstubAllGlobals()
})

describe('browser hot-reload revision forwarding', () => {
  it('prefetches the announced cache key before refreshing the live entry', async () => {
    vi.stubGlobal('EventSource', FixtureEventSource)
    const id = '@fixture/chart'
    const rev = 'abcdef012345'
    const order: string[] = []
    const refresh = vi.fn(async () => { order.push('refresh') })
    const prefetch = vi.fn(async () => { order.push('prefetch') })
    const ctx = new Context()
    const entry = { options: { name: id }, refresh }
    const loader = { entries: () => [entry] } as unknown as Loader
    ctx.provide('loader', loader)
    ctx.provide('modules', { prefetch } as unknown as ClientModuleLoader)
    const mount = ctx.plugin({ apply, inject })
    await mount.await()
    try {
      const channel = FixtureEventSource.latest
      if (channel === undefined) throw new Error('No event source mounted')
      expect(channel.url).toBe(EVENTS_ENDPOINT)
      channel.deliver({ type: 'rebuilt', id })
      channel.deliver({ type: 'rebuilt', id, rev })
      await expect.poll(() => refresh.mock.calls.length).toBe(1)
      expect(prefetch).toHaveBeenCalledExactlyOnceWith(id, rev)
      expect(order).toEqual(['prefetch', 'refresh'])
    } finally {
      await mount.dispose()
    }
    expect(FixtureEventSource.latest?.close).toHaveBeenCalledOnce()
  })
})
