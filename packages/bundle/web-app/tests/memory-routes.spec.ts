import { createServer, type RequestListener } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import type { Context } from '@phoenix-ai/cordis'
import { expect, it, vi } from 'vitest'
import { registerMemoryRoutes } from '../src/memory-routes.ts'

it('accepts only local same-origin Settings requests with a valid typed action', async () => {
  const server = createServer()
  const managePersonalMemory = vi.fn(async () => ({ total: 0, items: [], projects: [null] }))
  const register = vi.fn(({ handler }: { handler: RequestListener }) => {
    server.on('request', handler)
    return () => server.off('request', handler)
  })
  const context = (host: string) => ({
    webServer: { host, register }, learningMemory: { managePersonalMemory }, effect: vi.fn(),
  } as unknown as Context)
  registerMemoryRoutes(context('0.0.0.0'))
  expect(register).not.toHaveBeenCalled()
  registerMemoryRoutes(context('127.0.0.1'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const send = (source: string, action: string, marker = '1') => fetch(origin + '/phoenix-owner-memory', {
      method: 'POST', headers: { origin: source, 'content-type': 'application/json',
        'sec-fetch-site': 'same-origin', 'x-phoenix-owner-memory': marker },
      body: JSON.stringify({ action, project: null }),
    })
    expect((await send('https://example.org', 'list')).status).toBe(403)
    expect((await send(origin, 'list', '0')).status).toBe(403)
    expect((await send(origin, 'forget')).status).toBe(409)
    expect((await send(origin, 'shell')).status).toBe(409)
    expect(managePersonalMemory).not.toHaveBeenCalled()
    const ok = await send(origin, 'list')
    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toBe('no-store')
    expect(managePersonalMemory).toHaveBeenCalledOnce()
  } finally {
    server.close()
    await once(server, 'close')
  }
})
