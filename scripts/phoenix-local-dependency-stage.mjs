import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm, statfs } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { planVerifiedDependencies } from './phoenix-local-autotune.mjs'

/** Stage a trusted Host plan in a private directory; never extract, execute or activate artifacts. */
export async function stageVerifiedDependencies(plan, { root, allowedOrigins, signal, timeoutMs = 120000, fetchArtifact = globalThis.fetch } = {}) {
  if (plan?.status !== 'planned' || !Array.isArray(plan.actions) || plan.actions.length > 128 || !Number.isSafeInteger(plan.downloadBytes) || plan.downloadBytes < 0 || typeof root !== 'string' || !isAbsolute(root) || !Array.isArray(allowedOrigins) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000 || typeof fetchArtifact !== 'function') throw new Error('Invalid staging input')
  let bytes = 0
  const ids = new Set()
  const actions = []
  for (const action of plan.actions) {
    if (!action || typeof action.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(action.id) || ids.has(action.id) || typeof action.version !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/.test(action.version) || typeof action.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(action.sha256) || !Number.isSafeInteger(action.bytes) || action.bytes <= 0 || typeof action.url !== 'string') throw new Error('Invalid staging artifact')
    const url = new URL(action.url)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href !== action.url || !allowedOrigins.includes(url.origin)) throw new Error('Untrusted artifact URL')
    ids.add(action.id)
    actions.push({ id: action.id, version: action.version, url: action.url, bytes: action.bytes, sha256: action.sha256 })
    bytes += action.bytes
    if (!Number.isSafeInteger(bytes) || bytes > plan.downloadBytes) throw new Error('Invalid staging budget')
  }
  if (bytes !== plan.downloadBytes) throw new Error('Invalid staging budget')
  signal?.throwIfAborted()
  if (!actions.length) return { status: 'staged', directory: null, artifacts: [] }
  const disk = await statfs(root, { bigint: true })
  if (disk.bavail * disk.bsize < BigInt(bytes)) throw new Error('Insufficient staging disk capacity')
  signal?.throwIfAborted()
  const directory = await mkdtemp(join(root, 'phoenix-deps-'))
  const artifacts = []
  try {
    for (const [index, action] of actions.entries()) {
      const deadline = AbortSignal.timeout(timeoutMs)
      const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
      requestSignal.throwIfAborted()
      const response = await fetchArtifact(action.url, { redirect: 'error', signal: requestSignal })
      if (!response.ok || response.redirected || !response.body) {
        await response.body?.cancel().catch(() => {})
        throw new Error('Artifact download rejected')
      }
      const hash = createHash('sha256')
      let received = 0
      const verify = new Transform({ transform(chunk, _encoding, callback) {
        received += chunk.length
        if (received > action.bytes) return callback(new Error('Artifact exceeds declared size'))
        hash.update(chunk)
        callback(null, chunk)
      } })
      const path = join(directory, `${index}.artifact`)
      await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal: requestSignal })
      if (received !== action.bytes || hash.digest('hex') !== action.sha256) throw new Error('Artifact integrity mismatch')
      artifacts.push({ id: action.id, version: action.version, sha256: action.sha256, path, bytes: received })
    }
    signal?.throwIfAborted()
    return { status: 'staged', directory, artifacts }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

/** Plan then stage dependencies. The Host must authenticate the manifest and own the policy and root. */
export async function prepareVerifiedDependencies(requiredIds, manifest, installed, policy, options) {
  const plan = planVerifiedDependencies(requiredIds, manifest, installed, policy)
  if (plan.status !== 'planned') return plan
  return stageVerifiedDependencies(plan, { ...options, allowedOrigins: policy.allowedOrigins })
}
