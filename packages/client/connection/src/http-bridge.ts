/**
 * node:http ↔ WHATWG fetch bridge for the /api transport (host side of the
 * web carrier; the fetch-shaped handler itself is transport-agnostic).
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { freemem, totalmem } from 'node:os'

/** Default carrier cap for all HTTP RPC bodies: sized for the default
 * aggregate image limit (200 MiB) after base64 expansion plus envelope
 * headroom (~267.7 MiB required), rounded up for slack. The bridge buffers
 * each body in memory, so this cap is also the per-request resident bound. */
export const DEFAULT_MAX_REQUEST_BODY_BYTES = 300 * 1024 * 1024

/** Aggregate buffered HTTP memory budget, recalculated for each admission.
 * Account for the chunks, concatenation and Fetch's body copy. The OS reading
 * is advisory; reservations cover concurrent requests before allocations land.
 */
export class HttpBodyBudget {
  private reserved = 0

  constructor(private readonly memory = () => ({ total: totalmem(), free: freemem() })) {}

  /** Reserve additional bytes, or refuse without changing current reservations. */
  acquire(bytes: number): boolean {
    const { total, free } = this.memory()
    if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isFinite(total) || !Number.isFinite(free) || total <= 0) return false
    const reserve = Math.max(512 * 1024 ** 2, Math.min(4 * 1024 ** 3, total * 0.1))
    if (this.reserved + bytes > Math.min(total * 0.2, Math.max(0, free - reserve))) return false
    this.reserved += bytes
    return true
  }

  /** Release only the bytes previously acquired by the owning request. */
  release(bytes: number): void {
    this.reserved = Math.max(0, this.reserved - bytes)
  }
}

const bodyBudget = new HttpBodyBudget()

/** Transport-independent request handler consumed by the Host HTTP bridge. */
export interface FetchHandler {
  /**
   * Handle one standard Fetch request.
   * @param request - request produced by the active transport bridge.
   * @returns complete or streaming Fetch response.
   */
  fetch(request: Request): Promise<Response>
}

/**
 * Bridge one node:http request to the fetch-shaped handler (client close
 * aborts; SSE bodies stream out chunk by chunk).
 * @param req - incoming node:http request (fully read before dispatch).
 * @param res - node:http response the bridge writes and owns to completion.
 * @param apiHandler - fetch-shaped API carrier the request is dispatched to.
 * @param maxRequestBodyBytes - maximum body bytes buffered before dispatch.
 */
export async function bridge(
  req: IncomingMessage,
  res: ServerResponse,
  apiHandler: FetchHandler,
  maxRequestBodyBytes = DEFAULT_MAX_REQUEST_BODY_BYTES,
): Promise<void> {
  let reserved = 0
  try {
    await bridgeRequest(req, res, apiHandler, maxRequestBodyBytes, bytes => {
      const charge = bytes * 3
      if (!bodyBudget.acquire(charge)) return false
      reserved += charge
      return true
    })
  } finally {
    bodyBudget.release(reserved)
  }
}

async function bridgeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  apiHandler: FetchHandler,
  maxRequestBodyBytes: number,
  acquire: (bytes: number) => boolean,
): Promise<void> {
  const abort = new AbortController()
  // Client-disconnect detection MUST hang off the response, not the request:
  // since Node 16, IncomingMessage 'close' fires as soon as the request body is
  // fully consumed (immediately for a bodyless GET), which would abort every SSE
  // stream right after open. ServerResponse 'close' fires on connection teardown;
  // writableEnded distinguishes a normal end() from the client going away.
  res.on('close', () => {
    if (!res.writableEnded) abort.abort()
  })
  const declaredLength = req.headers['content-length']
  if (declaredLength !== undefined && Number(declaredLength) > maxRequestBodyBytes) {
    res.writeHead(413, { connection: 'close' })
    res.end()
    req.destroy()
    return
  }
  const chunks: Buffer[] = []
  let received = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    received += buffer.byteLength
    if (received > maxRequestBodyBytes) {
      res.writeHead(413, { connection: 'close' })
      res.end()
      req.destroy()
      return
    }
    if (!acquire(buffer.byteLength)) {
      res.writeHead(503, { connection: 'close', 'retry-after': '1' })
      res.end()
      req.destroy()
      return
    }
    chunks.push(buffer)
  }
  /* v8 ignore next 3 -- `??` arms: node:http always sets url/method on server
  requests; the fields are only optional on the client-side IncomingMessage type */
  // Avoid a redundant copy for a single chunk and release the chunk list before
  // awaiting a potentially long-lived handler or response stream.
  const body = chunks.length === 1 ? chunks[0] : chunks.length > 1 ? Buffer.concat(chunks) : undefined
  chunks.length = 0
  const request = new Request(new URL(req.url ?? '/', 'http://dsh.internal'), {
    method: req.method ?? 'GET',
    headers: Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string') as [string, string][]),
    ...body !== undefined ? { body } : {},
    signal: abort.signal,
  })
  const response = await apiHandler.fetch(request)
  if (abort.signal.aborted) {
    void response.body?.cancel().catch(() => {})
    return
  }
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
  if (response.body === null) {
    res.end()
    return
  }
  const reader = response.body.getReader()
  const cancel = (): void => { void reader.cancel().catch(() => {}) }
  abort.signal.addEventListener('abort', cancel, { once: true })
  let completed = false
  try {
    if (abort.signal.aborted) cancel()
    while (!abort.signal.aborted) {
      const { done, value } = await reader.read()
      if (done) { completed = true; break }
      if (abort.signal.aborted) break
      // Preserve backpressure without parking the bridge on a dead socket.
      if (!res.write(value)) {
        await new Promise<void>((resolve) => {
          const finish = (): void => {
            res.off('drain', finish)
            abort.signal.removeEventListener('abort', finish)
            resolve()
          }
          res.once('drain', finish)
          abort.signal.addEventListener('abort', finish, { once: true })
          if (abort.signal.aborted) finish()
        })
      }
    }
    if (!abort.signal.aborted) res.end()
  } finally {
    abort.signal.removeEventListener('abort', cancel)
    if (!completed) cancel()
    reader.releaseLock()
  }
}
