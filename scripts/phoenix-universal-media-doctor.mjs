/** Universal Live & Image readiness probe. Read-only; never installs or launches a model. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const run = promisify(execFile)
const MiB = 1024 ** 2
// Conservative screening estimates, NOT verified allocations.
const profiles = { haru: 12000, zImageQ4: 8192, zImageFull: 16384 }
const reserve = 512

export function parseNvidiaDevices(stdout) {
  return String(stdout).split(/\r?\n/u).map(row => row.trim()).filter(Boolean).flatMap(row => {
    // Query fields are UUID, total MiB, free MiB, temperature C. No model names or localized labels.
    const [uuid, total, free, temperature, ...extra] = row.split(',').map(x => x.trim())
    if (extra.length || !/^GPU-[a-f0-9-]+$/iu.test(uuid ?? '')
      || !/^\d+$/u.test(total ?? '') || !/^\d+$/u.test(free ?? '')
      || !/^\d+$/u.test(temperature ?? '')) return []
    const totalMiB = Number(total), freeMiB = Number(free), temperatureC = Number(temperature)
    if (![totalMiB, freeMiB, temperatureC].every(Number.isSafeInteger)
      || totalMiB <= 0 || freeMiB > totalMiB || temperatureC > 120) return []
    return [{ uuid, totalMiB, freeMiB, temperatureC }]
  })
}

export function planUniversalMedia(devices) {
  const seen = new Set()
  const candidates = devices.filter(d => {
    if (seen.has(d.uuid)) return false
    seen.add(d.uuid)
    return Number.isSafeInteger(d.totalMiB) && Number.isSafeInteger(d.freeMiB)
      && Number.isSafeInteger(d.temperatureC) && d.freeMiB >= 0
      && d.freeMiB <= d.totalMiB && d.temperatureC >= 0 && d.temperatureC < 85
  }).sort((a, b) => b.freeMiB - a.freeMiB || a.uuid.localeCompare(b.uuid))
  const choose = (requiredMiB) => candidates.find(d => d.freeMiB >= requiredMiB + reserve)?.uuid ?? null
  const haru = choose(profiles.haru)
  // A nominal 12 GiB GPU can be tested in isolation, but never auto-admitted from this estimate.
  const haruTrial = candidates.find(d => d.totalMiB >= 12000 && d.freeMiB >= 11000)?.uuid ?? null
  const imageFull = choose(profiles.zImageFull)
  const imageQ4 = choose(profiles.zImageQ4)
  return {
    policy: 'local-only',
    voice: { candidate: haru ? 'haru-4b' : 'kokoro-with-streaming-asr',
      gpu: haru, isolatedTrialGpu: haruTrial, haruVerified: false },
    image: { candidate: imageFull ? 'z-image-turbo-full' : imageQ4 ? 'z-image-turbo-q4' : null,
      gpu: imageFull ?? imageQ4, verified: false },
    concurrentGpuExecutionAuthorized: false,
    requiresCudaAndLoadSmokeTest: true,
    requiresSharedAllocatorLease: true,
    estimatedReserveBytes: reserve * MiB,
    video: 'out-of-scope',
  }
}

export async function inspectUniversalMedia({ execute = run } = {}) {
  try {
    const { stdout } = await execute(process.platform === 'win32' ? 'nvidia-smi.exe' : 'nvidia-smi', [
      '--query-gpu=uuid,memory.total,memory.free,temperature.gpu',
      '--format=csv,noheader,nounits',
    ], { timeout: 5000, maxBuffer: 32768, windowsHide: true })
    const devices = parseNvidiaDevices(stdout)
    return { status: devices.length ? 'nvidia-observed' : 'no-valid-gpu-telemetry',
      devices, plan: planUniversalMedia(devices) }
  } catch {
    return { status: 'nvidia-telemetry-unavailable', devices: [], plan: planUniversalMedia([]) }
  }
}

async function selfTest() {
  const d = (free, temp = 50, total = 24576) => ({ uuid: 'GPU-a', freeMiB: free, totalMiB: total, temperatureC: temp })
  assert.deepEqual(parseNvidiaDevices('GPU-a, 12288, 10000, 40\nbroken\nGPU-b, 100, 200, 50'), [
    { uuid: 'GPU-a', totalMiB: 12288, freeMiB: 10000, temperatureC: 40 },
  ])
  assert.equal(planUniversalMedia([]).voice.gpu, null)
  assert.equal(planUniversalMedia([d(12000, 50, 12288)]).voice.gpu, null)
  assert.equal(planUniversalMedia([d(12000, 50, 12288)]).voice.isolatedTrialGpu, 'GPU-a')
  assert.equal(planUniversalMedia([d(15000)]).voice.candidate, 'haru-4b')
  assert.equal(planUniversalMedia([d(9000)]).image.candidate, 'z-image-turbo-q4')
  assert.equal(planUniversalMedia([d(20000)]).image.candidate, 'z-image-turbo-full')
  assert.equal(planUniversalMedia([d(20000, 85)]).image.gpu, null)
  assert.equal(planUniversalMedia([d(20000)]).voice.haruVerified, false)
  assert.equal(planUniversalMedia([d(20000)]).concurrentGpuExecutionAuthorized, false)
  assert.equal((await inspectUniversalMedia({ execute: async () => { throw Error('missing') } })).status, 'nvidia-telemetry-unavailable')
  process.stdout.write('Universal media probe self-test passed\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--self-test')) await selfTest()
  else process.stdout.write(JSON.stringify(await inspectUniversalMedia(), null, 2) + '\n')
}
