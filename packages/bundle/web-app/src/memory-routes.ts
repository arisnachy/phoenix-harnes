/** Private desktop settings for deliberate edits to personal memory. */
import type { Context } from '@phoenix-ai/cordis'
import type { OwnerMemoryRequest } from '@phoenix-ai/dsh-session-learning'
import type { IncomingMessage } from 'node:http'
import { miniBrowserRequestAllowed, miniBrowserSingleHeader } from './mini-browser.ts'

function scope(value: unknown): value is string | null {
  return value === null || typeof value === 'string' && value.length > 0 && value.length <= 256
}

async function parse(req: IncomingMessage): Promise<OwnerMemoryRequest> {
  let bytes = 0
  const parts: Buffer[] = []
  for await (const part of req as AsyncIterable<Buffer>) {
    bytes += part.length
    if (bytes > 4096) throw Error('Oversized')
    parts.push(part)
  }
  const data = JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>
  const { project, offset = 0, search = '', action, id, target, text } = data
  if (!scope(project) || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
    || typeof search !== 'string' || search.length > 120) throw Error('Invalid scope')
  const base = { project, offset, search }
  if (action === 'list') return { ...base, action }
  if (typeof id !== 'string' || !/^cognitive-[0-9a-f-]{36}$/u.test(id)) throw Error('Invalid id')
  if (action === 'forget') return { ...base, action, id }
  if (action === 'edit' && typeof text === 'string') return { ...base, action, id, text }
  if (action === 'copy' && scope(target)) return { ...base, action, id, target }
  throw Error('Unknown operation')
}

/** Mount only on the private loopback Host, outside mobile and model tools.
 * @param ctx - Cordis context with memory and local HTTP server.
 */
export function registerMemoryRoutes(ctx: Context): void {
  if (ctx.webServer.host !== '127.0.0.1') return
  const path = '/phoenix-owner-memory'
  const dispose = ctx.webServer.register({ kind: 'prefix', path, handler: async (req, res) => {
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(JSON.stringify(data))
    }
    const { host, origin } = req.headers
    if (req.method !== 'POST' || req.url !== path || !origin || req.headers['content-type'] !== 'application/json'
      || req.headers['sec-fetch-site'] !== 'same-origin'
      || !miniBrowserRequestAllowed({ remoteAddress: req.socket.remoteAddress, host, origin,
        marker: miniBrowserSingleHeader(req.headers['x-phoenix-owner-memory']), fetchSite: req.headers['sec-fetch-site'] })) {
      reply(403, {})
      return
    }
    try {
      const request = await parse(req)
      reply(200, await ctx.learningMemory.managePersonalMemory(request))
    } catch {
      reply(409, {})
    }
  } })
  ctx.effect(() => dispose, 'memory.ownerSettings')
}
