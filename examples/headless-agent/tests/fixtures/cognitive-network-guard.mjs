import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const originalFetch = globalThis.fetch
const allowedOrigins = new Set((process.env.DSH_COGNITIVE_ALLOWED_ORIGINS ?? '')
  .split(',').map(value => value.trim()).filter(Boolean).map(value => new URL(value).origin))
const rewriteFrom = process.env.DSH_COGNITIVE_REWRITE_FROM
  ? new URL(process.env.DSH_COGNITIVE_REWRITE_FROM).origin : undefined
const rewriteTo = process.env.DSH_COGNITIVE_REWRITE_TO
  ? new URL(process.env.DSH_COGNITIVE_REWRITE_TO).origin : undefined
writeFileSync(resolve('.dsh/cognitive-network-scope.txt'), [...allowedOrigins].join(','), { mode: 0o600 })

globalThis.fetch = async (input, init) => {
  const rawUrl = input instanceof Request ? input.url : String(input)
  let url = new URL(rawUrl)
  let target = input
  if (rewriteFrom !== undefined && rewriteTo !== undefined && url.origin === rewriteFrom) {
    const rewritten = new URL(`${url.pathname}${url.search}`, rewriteTo)
    target = input instanceof Request ? new Request(rewritten, input) : rewritten
    url = rewritten
  }
  if (url.protocol !== 'http:' || !allowedOrigins.has(url.origin)) {
    throw new Error(`cognitive snapshot blocked unconfigured fetch: ${url.origin}`)
  }
  return originalFetch(target, { ...init, redirect: 'error' })
}
