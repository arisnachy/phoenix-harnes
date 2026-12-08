import { createHash } from 'node:crypto'

const base = 'https://github.com/ggml-org/llama.cpp/releases/download/'
const maxMarkerBytes = 32

function row(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function assetList(release: Record<string, unknown>): Record<string, unknown>[] {
  const assets = release['assets']
  return Array.isArray(assets) ? (assets as unknown[]).map(row) : []
}

function assetDigest(asset: Record<string, unknown>): string | undefined {
  const digest = asset['digest']
  return typeof digest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(digest) ? digest.slice(7) : undefined
}

/** Resolve the official stable release's verified nightly build marker.
 * @param release - Official latest release metadata, not arbitrary URLs.
 * @param fetcher - Injectable transport.
 * @returns Build tag only when the official tiny marker matches its digest.
 */
export async function stableLlamaBuild(release: Record<string, unknown>, fetcher: typeof fetch): Promise<string | undefined> {
  const tag = release['tag_name']
  if (release['draft'] !== false || release['prerelease'] !== false || typeof tag !== 'string') return undefined
  if (/^b\d{1,8}$/u.test(tag)) return tag
  if (!/^v\d{1,6}\.\d{1,6}\.\d{1,6}$/u.test(tag)) return undefined
  const marker = assetList(release).find(asset => asset['name'] === 'nightly-tag.txt')
  if (marker === undefined) return undefined
  const digest = assetDigest(marker)
  const size = marker['size']
  const canonical = base + tag + '/nightly-tag.txt'
  if (digest === undefined || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 3 || size > maxMarkerBytes
    || marker['browser_download_url'] !== canonical) return undefined
  const signal = AbortSignal.timeout(10_000)
  let url = canonical
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetcher(url, { redirect: 'manual', signal })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (location === null) return undefined
      const next = new URL(location, url)
      if (next.protocol !== 'https:' || next.username || next.password || next.port
        || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname)) return undefined
      url = next.href
      continue
    }
    if (!response.ok || response.body === null) return undefined
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        bytes += part.value.byteLength
        if (bytes > size) return undefined
        chunks.push(part.value)
      }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
    const contents = Buffer.concat(chunks)
    if (bytes !== size || createHash('sha256').update(contents).digest('hex') !== digest) return undefined
    const build = contents.toString('utf8').trim()
    return /^b\d{1,8}$/u.test(build) ? build : undefined
  }
  return undefined
}

export interface VerifiedLlamaAsset {
  readonly name: string
  readonly sourceUrl: string
  readonly sha256: string
  readonly sizeBytes: number
}

/** Construct a Windows runtime manifest from the exact stable-linked build.
 * @param build - Verified build marker from the stable release.
 * @param release - Official metadata for that exact build.
 * @param backend - Supported Windows x64 runtime backend.
 * @returns Complete integrity-pinned artifacts, or undefined if any are missing.
 */
export function stableLlamaAssets(build: string, release: Record<string, unknown>, backend: 'cpu' | 'cuda' | 'vulkan'): VerifiedLlamaAsset[] | undefined {
  if (!/^b\d{1,8}$/u.test(build) || release['tag_name'] !== build || release['draft'] !== false) return undefined
  const names = backend === 'cuda' ? ['llama-' + build + '-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip']
    : ['llama-' + build + '-bin-win-' + backend + '-x64.zip']
  const result: VerifiedLlamaAsset[] = []
  for (const name of names) {
    const asset = assetList(release).find(item => item['name'] === name)
    if (asset === undefined) return undefined
    const sha256 = assetDigest(asset)
    const sizeBytes = asset['size']
    const sourceUrl = base + build + '/' + name
    if (sha256 === undefined || typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0
      || sizeBytes > 2 * 1024 ** 3 || asset['browser_download_url'] !== sourceUrl) return undefined
    result.push({ name, sourceUrl, sha256, sizeBytes })
  }
  return result
}
