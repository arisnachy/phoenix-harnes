import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const engines = new Set(['ollama', 'strata'])
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function measure(group) {
  const samples = group?.samples
  if (!Array.isArray(samples) || samples.length < 2 || samples.length > 10 ||
    samples.some(sample => !sample || sample.visibleText !== true ||
      !positive(sample.ttftMs) || !positive(sample.elapsedMs) ||
      sample.ttftMs > sample.elapsedMs || !positive(sample.outputTokens) ||
      !positive(sample.endToEndTokensPerSecond))) return null
  return {
    ttftMs: median(samples.map(sample => sample.ttftMs)),
    tokensPerSecond: median(samples.map(sample => sample.endToEndTokensPerSecond)),
  }
}

/**
 * Compare existing synthetic benchmark reports for an explicitly attested
 * identical workload, hardware configuration and model artifact. Advisory
 * only: no downloads, device reservations, cloud calls or runtime changes.
 */
export function recommendLocalEngine(request) {
  const { hardwareKey, artifactKey, contextTokens, workloadKey, requiresTools, objective, candidates } = request
  const keys = [hardwareKey, artifactKey, workloadKey]
  if (keys.some(key => typeof key !== 'string' || !key.trim()) ||
    !Number.isSafeInteger(contextTokens) || contextTokens <= 0 ||
    typeof requiresTools !== 'boolean' || !['latency', 'throughput'].includes(objective) ||
    !Array.isArray(candidates) || candidates.length > 2) throw new Error('Invalid comparison request')
  const seen = new Set()
  const eligible = []
  const rejected = []
  for (const candidate of candidates) {
    const { backend } = candidate
    if (!engines.has(backend) || seen.has(backend)) throw new Error('Invalid or duplicate backend')
    seen.add(backend)
    let reason
    if (candidate.available !== true || candidate.admitted !== true) reason = 'not-admitted'
    else if (candidate.hardwareKey !== hardwareKey || candidate.artifactKey !== artifactKey ||
      candidate.workloadKey !== workloadKey || candidate.contextTokens !== contextTokens) reason = 'not-comparable'
    else if (candidate.report?.synthetic !== true ||
      (requiresTools && candidate.report.toolRoundTrip !== true)) reason = 'capability-unverified'
    const short = measure(candidate.report?.shortChat)
    const long = measure(candidate.report?.longChat)
    if (!reason && (!short || !long)) reason = 'measurement-unavailable'
    if (reason) rejected.push({ backend, reason })
    else eligible.push({ backend, short, long })
  }
  eligible.sort((a, b) => objective === 'latency'
    ? a.short.ttftMs - b.short.ttftMs
    : b.long.tokensPerSecond - a.long.tokensPerSecond)
  const first = eligible[0]
  const second = eligible[1]
  // Exact ties have no measured winner. No preference for GPU or CPU.
  const tie = second && (objective === 'latency'
    ? first.short.ttftMs === second.short.ttftMs
    : first.long.tokensPerSecond === second.long.tokensPerSecond)
  return {
    advisory: true,
    status: !first ? 'no-eligible-engine' : !second ? 'single-eligible-engine' : tie ? 'tie' : 'measured-preference',
    recommendedBackend: first && !tie ? first.backend : null,
    eligible,
    rejected,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const input = JSON.parse(await readFile(process.argv[2], 'utf8'))
    console.log(JSON.stringify(recommendLocalEngine(input), null, 2))
  } catch {
    console.error('Invalid or unreadable local engine comparison')
    process.exitCode = 1
  }
}
