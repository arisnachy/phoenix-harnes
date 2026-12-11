import { request } from 'node:http'
import { Readable } from 'node:stream'

/**
 * Dispatch a native Ollama chat on loopback without an independent fetch
 * header deadline. The caller's existing absolute and idle abort signals
 * own cancellation during prefill and streaming.
 * @param url - Native loopback chat endpoint.
 * @param headers - Forwarded request headers.
 * @param body - Exact serialized native request.
 * @param signal - Combined client, idle and absolute deadline signal.
 * @returns Streaming response, with no retries or redirects.
 */
export function requestOllamaChat(url: URL, headers: Headers, body: string | Uint8Array, signal: AbortSignal): Promise<Response> {
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username !== '' || url.password !== '' || url.pathname !== '/api/chat') {
    return Promise.reject(new Error('Expected native Ollama loopback chat endpoint'))
  }
  const outgoing = new Headers(headers)
  for (const name of ['content-length', 'transfer-encoding', 'host', 'connection', 'keep-alive', 'upgrade']) outgoing.delete(name)
  if (headers.get('connection')?.toLowerCase() === 'close') outgoing.set('connection', 'close')
  outgoing.set('accept-encoding', 'identity')
  outgoing.set('content-length', String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength))
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: Object.fromEntries(outgoing.entries()), signal }, incoming => {
      try {
        const status = incoming.statusCode ?? 502
        const resultHeaders = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) for (const item of value) resultHeaders.append(name, item)
          else if (value !== undefined) resultHeaders.set(name, value)
        }
        const empty = status === 204 || status === 205 || status === 304
        if (empty) incoming.resume()
        resolve(new Response(empty ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array<ArrayBuffer>>, {
          status, headers: resultHeaders,
        }))
      } catch (error) {
        incoming.destroy()
        reject(error)
      }
    })
    req.once('error', reject)
    req.end(body)
  })
}
