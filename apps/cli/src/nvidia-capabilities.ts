/** Optional NVIDIA capability bridge; never runs during normal PHOENIX startup. */
import { probeNvidiaService, rerankNvidia, nvidiaChat, submitCuopt, readCuoptSolution, type ServiceKind, type RerankInput } from './nvidia-services.ts'
import { freemem } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { dshHomePath } from '@phoenix-ai/dsh-home-paths'

type Result = { ok: boolean; elapsedMs: number; output: string }
type Runner = (program: string, args: string[]) => Result

function run(program: string, args: string[]): Result {
  const start = Date.now()
  const result = spawnSync(program, args, {
    shell: false, windowsHide: true, encoding: 'utf8', timeout: 30_000,
    maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  })
  return { ok: result.status === 0 && result.error === undefined,
    elapsedMs: Date.now() - start, output: result.stdout?.trim() ?? '' }
}

const probes: ReadonlyArray<readonly [string, string, string[]]> = [
  ['gpu', 'nvidia-smi', ['--query-gpu=name,memory.total,memory.free,driver_version', '--format=csv,noheader,nounits']],
  ['openshellCli', 'openshell', ['--version']],
  ['omsVerifier', 'model_signing', ['--help']],
  ['python', 'python', ['--version']],
]

/** Probe presence only: a CLI version is not evidence of runtime confinement. */
export function nvidiaDoctor(runner: Runner = run) {
  return Object.fromEntries(probes.map(([name, program, args]) => {
    const result = runner(program, args)
    return [name, { available: result.ok, elapsedMs: result.elapsedMs,
      ...(name === 'gpu' && result.ok ? { devices: result.output } : {}) }]
  }))
}

function assertRegularTree(path: string): void {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error('Unsupported skill filesystem entry')
  if (stat.isDirectory()) for (const name of readdirSync(path)) assertRegularTree(join(path, name))
}

export function verifiedSkillName(path: string): string {
  assertRegularTree(path)
  const source = readFileSync(join(path, 'SKILL.md'), 'utf8')
  const head = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(source)?.[1]
  const names = head?.match(/^name:[ \t]*[a-z0-9]+(?:-[a-z0-9]+)*[ \t]*$/gmu)
  if (names?.length !== 1 || (head?.match(/^name\s*:/gmu)?.length ?? 0) !== 1) throw new Error('Expected one canonical skill name')
  const name = names[0]?.slice(5).trim()
  if (!name || name.length > 64 || name !== basename(path)) throw new Error('Skill name must match its directory')
  if (!lstatSync(join(path, 'skill.oms.sig')).isFile()) throw new Error('Missing detached OMS signature')
  return name
}

/** Require an independently approved SHA-256 pin; do not trust a certificate beside downloaded content. */
export function verifyNvidiaSkill(path: string, certificate: string, pin: string, runner: Runner = run): string {
  const name = verifiedSkillName(path)
  if (!/^[a-f0-9]{64}$/iu.test(pin)) throw new Error('An independently verified SHA-256 certificate pin is required')
  if (!lstatSync(certificate).isFile()) throw new Error('Trust anchor must be a regular file')
  const digest = createHash('sha256').update(readFileSync(certificate)).digest('hex')
  if (digest !== pin.toLowerCase()) throw new Error('NVIDIA trust anchor pin mismatch')
  const result = runner('model_signing', ['verify', 'certificate', path, '--signature', join(path, 'skill.oms.sig'), '--certificate_chain', certificate])
  if (!result.ok) throw new Error('Strict OMS verification failed or verifier unavailable')
  return name
}

/** Explicit installation into the dedicated managed NVIDIA skill root, no rewriting and no overwrite. */
export function installNvidiaSkill(source: string, certificate: string, pin: string, root: string, runner: Runner = run): string {
  const name = verifyNvidiaSkill(source, certificate, pin, runner)
  const target = join(root, name)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (existsSync(target)) throw new Error('Skill already exists; no overwrite or automatic replacement')
  const staging = mkdtempSync(join(dirname(root), '.nvidia-skill-'))
  try {
    const staged = join(staging, name)
    cpSync(source, staged, { recursive: true, errorOnExist: true, force: false })
    verifyNvidiaSkill(staged, certificate, pin, runner)
    if (existsSync(target)) throw new Error('Skill already exists')
    renameSync(staged, target)
    return target
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** Execute a small actual GPU calculation, not just an import or package probe. */
export function nvidiaDataProbe(runner: Runner = run) {
  const checks = [
    ['cuDF', 'import cudf; assert int(cudf.Series([1,2,3]).sum()) == 6'],
    ['cuVS', 'import cupy as cp; from cuvs.neighbors import brute_force; x=cp.asarray([[0.,0.],[1.,1.]],dtype=cp.float32); i=brute_force.build(x,metric="sqeuclidean"); d,j=brute_force.search(i,x[:1],1); assert int(j[0,0]) == 0'],
  ] as const
  return Object.fromEntries(checks.map(([name, code]) => {
    const result = runner('python', ['-I', '-c', code])
    return [name, { passed: result.ok, elapsedMs: result.elapsedMs }]
  }))
}

/** Test an existing, explicitly named sandbox; never start a gateway or relax a policy. */
export function nvidiaSandboxProbe(name: string, runner: Runner = run) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(name)) throw new Error('Invalid sandbox name')
  const status = runner('openshell', ['sandbox', 'get', name])
  if (!status.ok) return { reachable: false, executionPassed: false }
  const result = runner('openshell', ['sandbox', 'exec', '-n', name, '--', '/bin/echo', 'PHOENIX_NVIDIA_PROBE'])
  return { reachable: true, executionPassed: result.ok && result.output.split(/\r?\n/u).includes('PHOENIX_NVIDIA_PROBE') }
}

/** Read-only route advice; existing ORION/HARDNESS must still admit and lease resources. */
export function chooseNvidiaRoute(freeRamMiB: number, freeVramMiB: number, requiredMiB: number, verifiedBackend: boolean) {
  if (![freeRamMiB, freeVramMiB, requiredMiB].every(Number.isFinite) || requiredMiB <= 0 || freeRamMiB < 0 || freeVramMiB < 0) throw new Error('Invalid resource estimate')
  if (verifiedBackend && freeRamMiB >= 2048 && freeVramMiB >= requiredMiB + 2048) return { backend: 'gpu', reason: 'verified backend with headroom' }
  if (freeRamMiB >= requiredMiB + 2048) return { backend: 'cpu', reason: 'GPU unavailable or insufficient headroom' }
  return { backend: 'defer', reason: 'insufficient free memory' }
}

/** Fetch official catalog metadata only. Never download or activate executable skill content. */
export async function refreshNvidiaCatalog(root: string, request: typeof fetch = fetch) {
  const response = await request('https://api.github.com/repos/NVIDIA/skills/git/trees/main?recursive=1', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'PHOENIX-NVIDIA-catalog' },
    signal: AbortSignal.timeout(15_000), redirect: 'error',
  })
  if (!response.ok) throw new Error('Official NVIDIA catalog unavailable')
  const data = await response.json() as { sha?: string; truncated?: boolean; tree?: Array<{ path: string; type: string }> }
  if (!data.sha || !/^[a-f0-9]{40}$/u.test(data.sha) || data.truncated !== false || !Array.isArray(data.tree)) throw new Error('Incomplete NVIDIA catalog')
  const signatures = new Set(data.tree.filter(item => item.type === 'blob' && item.path.endsWith('/skill.oms.sig')).map(item => dirname(item.path)))
  const skills = data.tree.filter(item => item.type === 'blob' && /^skills\/(?:[a-z0-9_-]+\/)+SKILL\.md$/iu.test(item.path))
    .map(item => ({ path: dirname(item.path), signaturePresent: signatures.has(dirname(item.path)), verified: false }))
  if (skills.length === 0) throw new Error('Empty NVIDIA catalog')
  const snapshot = { source: 'NVIDIA/skills', revision: data.sha, observedAt: new Date().toISOString(), skills }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const staging = mkdtempSync(join(root, '.catalog-'))
  try {
    const file = join(staging, 'catalog.json')
    writeFileSync(file, JSON.stringify(snapshot, null, 2), { mode: 0o600 })
    renameSync(file, join(root, 'catalog.json'))
  } finally { rmSync(staging, { recursive: true, force: true }) }
  return snapshot
}

export function nvidiaResourceAdvice(requiredMiB: number, verifiedBackend: boolean, runner: Runner = run) {
  const result = runner('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'])
  const values = result.ok ? result.output.split(/\r?\n/u).map(value => /^\d+$/u.test(value.trim()) ? Number(value) : 0) : []
  const freeVramMiB = Math.max(0, ...values)
  const freeRamMiB = Math.floor(freemem() / 1024 / 1024)
  return { freeRamMiB, freeVramMiB, ...chooseNvidiaRoute(freeRamMiB, freeVramMiB, requiredMiB, verifiedBackend) }
}

function recordNvidiaReceipt(kind: string, result: unknown): void {
  const root = dshHomePath('nvidia')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const staging = mkdtempSync(join(root, '.receipt-'))
  try {
    const path = join(staging, 'receipt.json')
    writeFileSync(path, JSON.stringify({ kind, observedAt: new Date().toISOString(), result }, null, 2), { mode: 0o600 })
    renameSync(path, join(root, 'last-receipt.json'))
  } finally { rmSync(staging, { recursive: true, force: true }) }
}

/** Opt-in metadata refresh; single flight, no service install or startup blocking. */
export function startNvidiaCatalogRefresh(root = dshHomePath('nvidia'), refresh = refreshNvidiaCatalog, intervalMs = 6 * 60 * 60 * 1000): () => void {
  let running = false
  let stopped = false
  const tick = async (): Promise<void> => {
    if (running || stopped) return
    running = true
    try { await refresh(root) } catch { /* preserve the last complete snapshot */ }
    finally { running = false }
  }
  const timer = setInterval(() => { void tick() }, intervalMs)
  timer.unref()
  void tick()
  return () => { stopped = true; clearInterval(timer) }
}

function readOperationInput(file: string): unknown {
  const path = resolve(file)
  const info = lstatSync(path)
  if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('Invalid operation input file')
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

const serviceKinds = new Set<string>(['retriever', 'dynamo', 'tensorrt', 'cuopt'])
const usage = 'dsh nvidia doctor | catalog-sync | resource-advice MIB | service-probe KIND ORIGIN | rerank ORIGIN JSON_FILE | chat ORIGIN JSON_FILE | cuopt-submit ORIGIN JSON_FILE | cuopt-solution ORIGIN ID | data-probe | sandbox-probe NAME | verify SKILL_DIR CERT SHA256 | install SKILL_DIR CERT SHA256'

export async function runNvidiaCapabilities(args: string[]): Promise<number> {
  try {
    const [command, first, second, third] = args
    if (!command || command === '--help' || command === '-h') { console.log(usage); return 0 }
    if (command === 'doctor' && args.length === 1) { console.log(JSON.stringify(nvidiaDoctor(), null, 2)); return 0 }
    if (command === 'catalog-sync' && args.length === 1) {
      console.log(JSON.stringify(await refreshNvidiaCatalog(dshHomePath('nvidia')), null, 2))
      return 0
    }
    if (command === 'resource-advice' && args.length === 2 && first) {
      // No persisted backend verification yet: refuse to claim GPU readiness.
      console.log(JSON.stringify(nvidiaResourceAdvice(Number(first), false), null, 2))
      return 0
    }
    if (command === 'service-probe' && args.length === 3 && first && second && serviceKinds.has(first)) {
      const result = await probeNvidiaService(first as ServiceKind, second)
      recordNvidiaReceipt('service-probe', result)
      console.log(JSON.stringify(result, null, 2))
      return result.reachable ? 0 : 1
    }
    if ((command === 'chat' || command === 'cuopt-submit' || command === 'cuopt-solution') && args.length === 3 && first && second) {
      const start = Date.now()
      const result = command === 'chat' ? await nvidiaChat(first, readOperationInput(second))
        : command === 'cuopt-submit' ? await submitCuopt(first, readOperationInput(second))
          : await readCuoptSolution(first, second)
      const successful = command === 'chat' ? 'complete' in result && result.complete
        : command === 'cuopt-solution' ? 'state' in result && result.state === 'solved' : true
      recordNvidiaReceipt(command, { elapsedMs: Date.now() - start, successful })
      console.log(JSON.stringify(result, null, 2))
      return successful ? 0 : 1
    }
    if (command === 'rerank' && args.length === 3 && first && second) {
      const inputPath = resolve(second)
      if (!lstatSync(inputPath).isFile() || lstatSync(inputPath).size > 2 * 1024 * 1024) throw new Error('Invalid ranking input file')
      const input = JSON.parse(readFileSync(inputPath, 'utf8')) as RerankInput
      const start = Date.now()
      const rankings = await rerankNvidia(first, input)
      recordNvidiaReceipt('rerank', { count: rankings.length, elapsedMs: Date.now() - start })
      console.log(JSON.stringify({ rankings }, null, 2))
      return 0
    }
    if (command === 'data-probe' && args.length === 1) {
      const result = nvidiaDataProbe()
      recordNvidiaReceipt('data-probe', result)
      console.log(JSON.stringify(result, null, 2))
      return Object.values(result).every(item => item.passed) ? 0 : 1
    }
    if (command === 'sandbox-probe' && args.length === 2 && first) {
      const result = nvidiaSandboxProbe(first)
      recordNvidiaReceipt('sandbox-probe', result)
      console.log(JSON.stringify(result, null, 2))
      return result.executionPassed ? 0 : 1
    }
    if ((command === 'verify' || command === 'install') && args.length === 4 && first && second && third) {
      const path = resolve(first)
      const certificate = resolve(second)
      const result = command === 'verify'
        ? verifyNvidiaSkill(path, certificate, third)
        : installNvidiaSkill(path, certificate, third, dshHomePath('nvidia', 'skills'))
      console.log(JSON.stringify({ verified: true, result }))
      return 0
    }
    console.error(usage)
    return 2
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'NVIDIA operation failed')
    return 1
  }
}
