import { randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { Context } from '@phoenix-ai/cordis'
import { defineTool, type JsonValue, type ToolDefinition } from '@phoenix-ai/dsh-tools'
import type { RealityContextEngine } from './reality-context.ts'

const DOWNLOAD_BYTES = 2_000_000
const DOWNLOAD_URL = 'https://speed.cloudflare.com/__down?bytes=2000000'

/** Explicit, bounded HTTPS throughput sample. No upload or periodic traffic. */
export async function measureInternetDownload(signal?: AbortSignal, request: typeof fetch = fetch): Promise<Record<string, JsonValue>> {
  const started = performance.now()
  let bytes = 0
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const timeout = AbortSignal.timeout(12_000)
    const response = await request(DOWNLOAD_URL, { redirect: 'error', cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    if (!response.ok || !response.body) throw Error('download-unavailable')
    reader = response.body.getReader()
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > DOWNLOAD_BYTES) throw Error('download-size-mismatch')
    }
    if (bytes !== DOWNLOAD_BYTES) throw Error('download-incomplete')
    const elapsedMs = Math.max(1, performance.now() - started)
    return { status: 'measured', downloadMbps: Math.round(bytes * 8 / elapsedMs / 1000 * 100) / 100,
      uploadMbps: null, bytes, elapsedMs: Math.round(elapsedMs), source: DOWNLOAD_URL, observedAt: new Date().toISOString(),
      rule: 'Single HTTPS download sample including connection overhead; not maximum ISP capacity or upload speed.' }
  } catch {
    return { status: 'unavailable', downloadMbps: null, uploadMbps: null, bytes, source: DOWNLOAD_URL, observedAt: new Date().toISOString() }
  } finally {
    if (reader) { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  }
}


// The legacy 2 MB probe remains available for compatibility, but explicit
// bandwidth requests use independent, adaptive measurements against one edge.
const SPEED_ORIGIN = 'https://speed.cloudflare.com'
const DOWNLOAD_SIZES = [2_000_000, 8_000_000, 32_000_000]
const UPLOAD_SIZES = [1_000_000, 4_000_000, 12_000_000]
type TransferSample = { bytes: number; elapsedMs: number; mbps: number }
const round = (value: number) => Math.round(value * 100) / 100

/** Explicit network quality test; all traffic is synthetic and bounded. */
export async function measureInternetQuality(signal?: AbortSignal, request: typeof fetch = fetch): Promise<Record<string, JsonValue>> {
  const budget = AbortSignal.timeout(55_000)
  const active = signal ? AbortSignal.any([signal, budget]) : budget
  const observedAt = new Date().toISOString()
  const latency: number[] = []
  const download: TransferSample[] = []
  const upload: TransferSample[] = []
  const options = () => ({ redirect: 'error' as const, cache: 'no-store' as const, signal: AbortSignal.any([active, AbortSignal.timeout(8_000)]) })
  const probe = async () => {
    const started = performance.now()
    const response = await request(SPEED_ORIGIN + '/__down?bytes=0', options())
    try {
      if (!response.ok) throw Error('latency-unavailable')
      const elapsed = performance.now() - started
      return round(elapsed)
    } finally {
      await response.body?.cancel().catch(() => undefined)
    }
  }
  // Warm up DNS/TLS separately. Never report it as idle latency.
  if (!active.aborted) {
    try { await probe() } catch { /* other independent phases may still work */ }
  }
  for (let i = 0; i < 5 && !active.aborted; i++) {
    try { latency.push(await probe()) } catch { /* keep successful samples only */ }
  }
  const transfer = async (direction: 'download' | 'upload', size: number): Promise<TransferSample> => {
    // Allocate synthetic random bytes before timing; no files or user data are sent.
    const body = direction === 'upload' ? new Uint8Array(randomBytes(size)) : undefined
    const started = performance.now()
    const response = direction === 'download'
      ? await request(SPEED_ORIGIN + '/__down?bytes=' + size, options())
      : await request(SPEED_ORIGIN + '/__up', { ...options(), method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: body! })
    let bytes = 0
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      if (!response.ok) throw Error('transfer-unavailable')
      if (direction === 'download') {
        if (!response.body) throw Error('download-unavailable')
        reader = response.body.getReader()
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > size) throw Error('download-size-mismatch')
        }
        if (bytes !== size) throw Error('download-incomplete')
      } else {
        // The documented upload sink acknowledges a successful POST.
        bytes = size
      }
      if (active.aborted) throw Error('cancelled')
      const elapsedMs = Math.max(1, performance.now() - started)
      return { bytes, elapsedMs: round(elapsedMs), mbps: round(bytes * 8 / elapsedMs / 1000) }
    } finally {
      if (reader) {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      } else {
        await response.body?.cancel().catch(() => undefined)
      }
    }
  }
  // Independent phases: a failed download must not suppress the upload result.
  for (const [direction, sizes, samples] of [
    ['download', DOWNLOAD_SIZES, download],
    ['upload', UPLOAD_SIZES, upload],
  ] as const) {
    for (const size of sizes) {
      if (active.aborted) break
      try {
        const sample = await transfer(direction, size)
        samples.push(sample)
        if (sample.elapsedMs >= 1_000) break
      } catch { break }
    }
  }
  const sorted = [...latency].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const median = sorted.length === 0 ? null : round(((sorted[middle] ?? 0) + (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0)) / 2)
  const jitter = latency.length < 2 ? null : round(latency.slice(1).reduce((sum, value, i) => sum + Math.abs(value - (latency[i] ?? value)), 0) / (latency.length - 1))
  const down = download.at(-1)
  const up = upload.at(-1)
  return {
    status: signal?.aborted ? 'cancelled' : down && up && median !== null ? 'measured' : down || up || median !== null ? 'partial' : 'unavailable',
    downloadMbps: down?.mbps ?? null,
    uploadMbps: up?.mbps ?? null,
    latencyMs: median,
    jitterMs: jitter,
    latencyMethod: 'HTTPS request-to-response-headers; not ICMP ping',
    latencySamplesMs: latency,
    downloadSamples: download,
    uploadSamples: upload,
    bytes: down?.bytes ?? 0,
    elapsedMs: down?.elapsedMs ?? null,
    source: SPEED_ORIGIN,
    observedAt,
    rule: 'Adaptive HTTPS throughput to one Cloudflare edge, including HTTP overhead. Upload measures acknowledged synthetic POST duration. Not ISP line capacity, router-wide traffic, ICMP loss or loaded latency. Maximum requested payload: 42 MB down and 17 MB up.',
  }
}

/**
 * Create the read-only tool that waits for current Reality Context evidence.
 * Fresh mode respects signal TTLs; full mode deliberately reprobes every host
 * and runtime signal before returning.
 * @param engine - Reality Context engine used to refresh and snapshot evidence.
 * @param ctx - Cordis context supplying live runtime services.
 * @returns read-only model tool for synchronized Reality Context snapshots.
 */
export function createRealitySnapshotTool(
  engine: RealityContextEngine,
  ctx: Context,
): ToolDefinition {
  return defineTool({
    name: 'phoenix_reality_now',
    description: 'Read Phoenix\'s current verified Reality Context. Use this before an environment-sensitive decision when the prompt snapshot is stale, unknown, or the action is high-impact. mode=fresh waits for due probes while respecting TTLs; mode=full forces all configured host/runtime probes to run again. mode=location resolves geographic names locally from public GeoNames data for an authorized position. mode=bandwidth explicitly runs a bounded adaptive HTTPS download, upload and idle HTTPS latency test only when the user requests internet speed. This tool is read-only and never grants permissions.',
    parameters: {
      mode: {
        type: 'string',
        enum: ['fresh', 'full', 'location', 'bandwidth'],
        description: 'fresh = refresh only expired/missing signals; full = force every configured Reality Context probe now; location = resolve a permitted position to city, province, country and nearby district (downloads public datasets if missing); bandwidth = explicit adaptive download, upload and HTTPS latency measurement.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (args.mode === 'bandwidth') return await measureInternetQuality(exec.signal)
      const assembly = exec.agent === undefined ? undefined : { agent: exec.agent }
      if (args.mode === 'location') await engine.refreshLocationNames(ctx, assembly)
      else await engine.refreshNow(ctx, args.mode === 'full', assembly)
      const snapshot = engine.snapshot(
        ctx,
        new Date(),
        assembly,
      )
      return JSON.parse(JSON.stringify(snapshot)) as Record<string, JsonValue>
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: args.mode === 'bandwidth' ? 'Measure internet download, upload and latency' : args.mode === 'location' ? 'Resolve geographic place' : args.mode === 'full' ? 'Refresh full reality state' : 'Refresh reality state',
        kind: 'read',
      }
    },
  })
}
