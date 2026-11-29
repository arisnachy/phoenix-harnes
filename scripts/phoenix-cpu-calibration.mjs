#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { availableParallelism, cpus, freemem, totalmem } from 'node:os'
import { resolve, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const names = ['avx', 'avx2', 'avx512f', 'fma', 'avx512_vnni', 'avx_vnni', 'amx_tile', 'amx_int8']
const unknown = () => Object.fromEntries(names.map(name => [name, null]))

// Linux reports OS-visible flags. Require support across all listed CPUs.
export function linuxCpuFeatures(raw) {
  const rows = raw.split(/\r?\n/u).filter(line => /^flags\s*:/u.test(line))
    .map(line => new Set(line.split(':')[1].trim().split(/\s+/u)))
  if (!rows.length) return unknown()
  return Object.fromEntries(names.map(name => [name, rows.every(row => row.has(name))]))
}

// Win32 feature IDs are documented by Microsoft. Unreported means unknown,
// not that a feature is absent (older OS versions cannot report all features).
export function windowsCpuFeatures(raw) {
  const features = unknown()
  const result = JSON.parse(raw)
  for (const name of ['avx', 'avx2', 'avx512f']) {
    if (result?.[name] === true) features[name] = true
  }
  return features
}

export async function inspectCpu() {
  let features = unknown()
  let source = 'unavailable'
  if (process.arch === 'x64') {
    try {
      if (process.platform === 'linux') {
        features = linuxCpuFeatures(await readFile('/proc/cpuinfo', 'utf8'))
        source = 'proc-cpuinfo'
      } else if (process.platform === 'win32') {
        const command = '$ErrorActionPreference="Stop"; Add-Type -Name Features -Namespace Phoenix -MemberDefinition \'[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(uint feature);\'; @{avx=[Phoenix.Features]::IsProcessorFeaturePresent(39);avx2=[Phoenix.Features]::IsProcessorFeaturePresent(40);avx512f=[Phoenix.Features]::IsProcessorFeaturePresent(41)} | ConvertTo-Json -Compress'
        const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
          { windowsHide: true, timeout: 12000, maxBuffer: 32768 })
        features = windowsCpuFeatures(result.stdout)
        source = 'win32-processor-feature'
      }
    } catch { /* Unknown evidence must not prevent CPU fallback. */ }
  }
  return { schema: 1, platform: process.platform, arch: process.arch,
    cpu: cpus()[0]?.model ?? null, logicalAvailable: availableParallelism(),
    memory: { totalBytes: totalmem(), freeBytes: freemem() }, source, features }
}

export function threadCandidates(logical) {
  const available = Number.isSafeInteger(logical) && logical > 0 ? logical : 1
  const budget = Math.max(1, Math.min(32, available - 1))
  return [...new Set([1, Math.max(1, Math.floor(budget / 2)), budget])].sort((a,b) => a-b)
}

// Only use exact CPU-only benchmark rows with a complete result per phase.
export function selectCpuThreads(rows, candidates) {
  if (!Array.isArray(rows)) throw new Error('Invalid llama-bench JSON')
  const samples = candidates.map(threads => {
    const valid = rows.filter(row => row?.n_threads === threads && row.n_gpu_layers === 0
      && Number.isFinite(row.avg_ts) && row.avg_ts > 0)
    const pp = valid.filter(row => row.n_prompt === 128 && row.n_gen === 0)
    const tg = valid.filter(row => row.n_prompt === 0 && row.n_gen === 32)
    if (pp.length !== 1 || tg.length !== 1) throw new Error('Incomplete or ambiguous CPU benchmark')
    return { threads, prefillTokensPerSecond: pp[0].avg_ts, generationTokensPerSecond: tg[0].avg_ts }
  })
  if (!samples.length) throw new Error('No CPU benchmark candidates')
  const best = key => {
    const peak = Math.max(...samples.map(sample => sample[key]))
    // Prefer fewer threads if they are within 3 percent of the measured peak.
    return samples.filter(sample => sample[key] >= peak * 0.97)
      .sort((a,b) => a.threads-b.threads)[0].threads
  }
  return { samples, recommended: { generation: best('generationTokensPerSecond'), prefill: best('prefillTokensPerSecond') } }
}

// Explicit offline diagnostic, using an existing trusted binary and GGUF file.
// Never download, activate a provider, change runtime settings or benchmark at boot.
export async function benchmarkCpu(executable, model) {
  const binary = resolve(executable)
  const weights = resolve(model)
  if (!/^llama-bench(?:\.exe)?$/iu.test(basename(binary)) || !/\.gguf$/iu.test(weights))
    throw new Error('Specify an installed llama-bench binary and a local GGUF file')
  const [binaryInfo, weightInfo] = await Promise.all([stat(binary), stat(weights)])
  if (!binaryInfo.isFile() || !weightInfo.isFile() || weightInfo.size <= 0)
    throw new Error('Benchmark requires existing files')
  if (freemem() < weightInfo.size * 1.25 + 2 * 1024 ** 3)
    throw new Error('Insufficient free RAM for a conservative CPU benchmark')
  const candidates = threadCandidates(availableParallelism())
  const { stdout } = await run(binary, ['-m', weights, '-p', '128', '-n', '32',
    '-ngl', '0', '-t', candidates.join(','), '-r', '3', '-o', 'json'],
    { windowsHide: true, timeout: 180000, maxBuffer: 2 * 1024 * 1024 })
  return selectCpuThreads(JSON.parse(stdout), candidates)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2)
    const cpu = await inspectCpu()
    if (!args.length) console.log(JSON.stringify(cpu, null, 2))
    else if (args.length === 3 && args[0] === '--benchmark') {
      console.log(JSON.stringify({ ...cpu, benchmark: await benchmarkCpu(args[1], args[2]) }, null, 2))
    } else throw new Error('Usage: node scripts/phoenix-cpu-calibration.mjs [--benchmark <llama-bench> <model.gguf>]')
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'CPU calibration failed')
    process.exitCode = 1
  }
}
