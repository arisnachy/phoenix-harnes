import { createServer } from 'node:http'
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from 'node:zlib'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

export interface MockServer {
  url: string
  paths: string[]
  requests: unknown[]
  headers: IncomingMessage['headers'][]
  readonly closedResponses: number
  responseClosed: Promise<void>
}

const servers: Server[] = []

/** Close every server opened since the last call; run from each spec's afterEach. */
export async function closeMockServers(): Promise<void> {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
}

/** A minimal complete text generation in pi-ai's chat-completions shape. */
export const textEvents = [
  '{"choices":[{"delta":{"role":"assistant","content":""},"index":0,"finish_reason":null}]}',
  '{"choices":[{"delta":{"content":"hello"},"index":0,"finish_reason":null}]}',
  '{"choices":[{"delta":{},"index":0,"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
  '[DONE]',
]

/** Local provider stand-in: replays scripted behaviors per request. */
export async function mockServer(script: {
  status?: number
  events?: string[]
  body?: string
  delayMs?: number
  headers?: Record<string, string>
}[]): Promise<MockServer> {
  const paths: string[] = []
  const requests: unknown[] = []
  const headers: IncomingMessage['headers'][] = []
  let closedResponses = 0
  const responseClosed = Promise.withResolvers<undefined>()
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    // A provider wire that probes WebSocket streaming first (pi-ai's Codex
    // dialect) gets its handshake destroyed, which is the same "no websocket
    // here" signal the real internet gives and drives its documented SSE
    // fallback instead of leaving the probe's socket open.
    server.on('upgrade', (_upgradeRequest: IncomingMessage, socket) => { socket.destroy() })
    response.on('close', () => {
      closedResponses += 1
      responseClosed.resolve(undefined)
    })
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    request.on('end', () => {
      paths.push(request.url ?? '')
      const body = Buffer.concat(chunks)
      let parsed: unknown
      if (body.length === 0) parsed = undefined
      else {
        try {
          // Modern provider SDKs may compress the actual JSON request.
          // Preserve the original bytes until the declared encoding is decoded.
          const encoding = request.headers['content-encoding']?.toLowerCase().trim()
          const bytes = encoding === 'gzip' ? gunzipSync(body)
            : encoding === 'deflate' ? inflateSync(body)
            : encoding === 'br' ? brotliDecompressSync(body)
            : encoding === 'zstd' ? zstdDecompressSync(body)
            : body
          parsed = JSON.parse(bytes.toString('utf8'))
        } catch {
          // An unrecognized binary payload must never masquerade as valid JSON.
          parsed = { binaryProbeBytes: body.length, contentEncoding: request.headers['content-encoding'] }
        }
      }
      requests.push(parsed)
      headers.push(request.headers)
      const behavior = script.shift() ?? { status: 500, body: 'script exhausted' }
      if (behavior.status !== undefined && behavior.status !== 200) {
        response.writeHead(behavior.status, { 'content-type': 'application/json', ...behavior.headers })
        response.end(behavior.body ?? '{}')
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      let index = 0
      const writeNext = (): void => {
        const event = behavior.events?.[index++]
        if (event === undefined) { response.end(); return }
        response.write(`data: ${event}\n\n`)
        if (behavior.delayMs === undefined) writeNext()
        else setTimeout(writeNext, behavior.delayMs)
      }
      writeNext()
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return {
    url: `http://127.0.0.1:${address.port}`,
    paths,
    requests,
    headers,
    responseClosed: responseClosed.promise,
    get closedResponses() { return closedResponses },
  }
}
