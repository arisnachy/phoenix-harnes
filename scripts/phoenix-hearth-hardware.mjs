// Detect only backends bundled with the already selected desktop runtime.
// No driver installation, system-wide PATH changes or external model downloads.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join, delimiter } from 'node:path'
import { lstat } from 'node:fs/promises'
const run = promisify(execFile)
const MiB = 1024 ** 2
const valid = n => Number.isSafeInteger(n) && n > 0

export function memoryPlan(weights, attention, free) {
  if (![weights, attention, free].every(valid)) return { checkpoints: 8 }
  // Reserve room for graph, recurrent state, OS and applications. Do not
  // increase context just because more memory is present.
  const required = weights + attention + Math.max(3072 * MiB, Math.ceil((weights + attention) / 4))
  if (!valid(required)) return { checkpoints: 8 }
  const spare = Math.max(0, free - required)
  return { required, checkpoints: 8 + Math.min(24, Math.floor(spare / (1024 * MiB))) }
}

export function cudaDevice(list, required) {
  if (!valid(required)) return
  const rows = list.trim().split(/\r?\n/u).map(row => row.trim()).filter(row => /^CUDA\d+:/u.test(row))
  // Do not assume peer access or pool VRAM across unrelated cards.
  const match = rows.length === 1 && /^CUDA0: (.+?) \((\d+) MiB, (\d+) MiB free\)$/u.exec(rows[0])
  if (!match) return
  const total = Number(match[2]), free = Number(match[3])
  if (!valid(total) || !valid(free) || free > total || total < 4096 || free * MiB < required) return
  return { device: 'CUDA0', name: match[1], totalMiB: total }
}

export function cudaCachePlan(list, required, compact) {
  if (!valid(required)) return
  const full = cudaDevice(list, required)
  if (full) return { evidence: full, kv: 'f16' }
  if (!valid(compact) || compact >= required) return
  const evidence = cudaDevice(list, compact)
  if (evidence) return { evidence, kv: 'q8_0' }
}

export async function desktopCuda(exe, required, signal, compact) {
  if (process.platform !== 'win32' || !valid(required) || process.env.PHOENIX_OLLAMA_CPU_ONLY === '1'
    || process.env.CUDA_VISIBLE_DEVICES === '-1') return
  const system = process.env.SystemRoot
  if (!system) return
  try {
    const { stdout } = await run(join(system, 'System32', 'nvidia-smi.exe'),
      ['--query-gpu=driver_version,memory.free', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 1200, maxBuffer: 32768, signal })
    const row = /^(\d+)\.\d+(?:\.\d+)?,\s*(\d+)$/u.exec(stdout.trim())
    if (!row || Number(row[1]) < 531 || Number(row[2]) * MiB < (valid(compact) ? Math.min(required, compact) : required)) return
    for (const version of Number(row[1]) >= 580 ? [13, 12] : [12]) {
      const folder = join(dirname(exe), 'cuda_v' + version)
      const backend = join(folder, 'ggml-cuda.dll')
      try {
        if (!(await lstat(folder)).isDirectory() || !(await lstat(backend)).isFile()) continue
        const env = cudaEnv(process.env, backend)
        const probe = await run(exe, ['--list-devices'], { env, cwd: dirname(exe), windowsHide: true,
          timeout: 4000, maxBuffer: 65536, signal })
        const plan = cudaCachePlan(probe.stdout + '\n' + probe.stderr, required, compact)
        if (plan) return { backend, kv: plan.kv, evidence: { ...plan.evidence, driver: row[1], version } }
      } catch { if (signal.aborted) return }
    }
  } catch { /* No verified device. The ordinary CPU route stays available. */ }
}

export function cudaEnv(base, backend) {
  const key = Object.keys(base).find(name => name.toUpperCase() === 'PATH') ?? 'PATH'
  return { ...base, [key]: dirname(backend) + delimiter + (base[key] ?? ''), GGML_BACKEND_PATH: backend }
}
