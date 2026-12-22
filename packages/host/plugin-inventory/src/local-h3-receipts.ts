import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'

interface Artifact { readonly sha: string; readonly bytes: number }
interface Parent { readonly ordinal: number; readonly acceptanceSha: string }
export interface H3Candidate {
  readonly attemptId: string
  readonly planSha: string
  readonly ordinal: number
  readonly shotId: string
  readonly video: Artifact
  readonly latent: Artifact
  readonly parent?: Parent
}
interface CandidateReceipt { readonly candidate: H3Candidate; readonly candidateSha: string }
interface AcceptedReceipt extends CandidateReceipt { readonly acceptanceSha: string }
interface Checks { readonly decision: 'verified'; readonly picture: true; readonly voice: true; readonly clocks: true }
type Verdict = Checks | { readonly decision: 'rejected'; readonly reason: string }

const key = /^[a-z0-9][a-z0-9_-]{0,79}$/u
const sha = /^[0-9a-f]{64}$/u
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const sizeLimit = 4 * 1024 ** 3

function exactKeys(value: object, allowed: readonly string[]): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(name => allowed.includes(name))
}
function asset(input: Artifact): Artifact {
  if (!input || !exactKeys(input, ['sha', 'bytes']) || !sha.test(input.sha) || typeof input.sha !== 'string'
    || !Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > sizeLimit) throw Error('Artefacto inválido.')
  return { sha: input.sha, bytes: input.bytes }
}
function canonical(value: H3Candidate): H3Candidate {
  if (!value || !exactKeys(value, ['attemptId', 'planSha', 'ordinal', 'shotId', 'video', 'latent', 'parent'])
    || typeof value.attemptId !== 'string' || !key.test(value.attemptId) || typeof value.shotId !== 'string' || !key.test(value.shotId)
    || typeof value.planSha !== 'string' || !sha.test(value.planSha) || !Number.isSafeInteger(value.ordinal)
    || value.ordinal < 1 || value.ordinal > 240) throw Error('Identidad, plan u ordinal inválido.')
  const { attemptId, planSha, ordinal, shotId, parent } = value
  if (parent === undefined ? ordinal > 1 : !parent || !exactKeys(parent, ['ordinal', 'acceptanceSha'])
    || ordinal < 2 || parent.ordinal !== ordinal - 1 || typeof parent.acceptanceSha !== 'string'
    || !sha.test(parent.acceptanceSha)) throw Error('Predecesor de toma inválido.')
  return {
    attemptId, planSha, ordinal, shotId, video: asset(value.video), latent: asset(value.latent),
    ...(parent ? { parent: { ordinal: parent.ordinal, acceptanceSha: parent.acceptanceSha } } : {}),
  }
}

async function dirs(workspace: string, parts: readonly string[], create = false): Promise<string> {
  let current = await realpath(workspace)
  for (const part of parts) {
    const next = join(current, part)
    if (create) await mkdir(next).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
    const info = await lstat(next)
    if (!info.isDirectory() || info.isSymbolicLink() || !same(await realpath(next), next)) throw Error('Ruta insegura de recibo.')
    current = next
  }
  return current
}
async function checkedFile(path: string) {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || !same(await realpath(path), path)) {
    throw Error('Archivo inseguro de recibo.')
  }
  return info
}
async function verifyArtifact(path: string, expected: Artifact, durable: boolean) {
  const initial = await checkedFile(path)
  if (initial.size !== BigInt(expected.bytes)) throw Error('Integridad: tamaño de artefacto distinto.')
  const file = await open(path, durable ? 'r+' : 'r')
  try {
    const sameFile = (info: typeof initial) => info.ino === initial.ino && info.dev === initial.dev && info.nlink === 1n
      && info.size === initial.size && info.mtimeNs === initial.mtimeNs && info.ctimeNs === initial.ctimeNs
    if (!sameFile(await file.stat({ bigint: true }))) throw Error('Integridad: el archivo cambió de identidad.')
    const digest = createHash('sha256')
    const buffer = Buffer.allocUnsafe(128 * 1024)
    for (;;) {
      const { bytesRead } = await file.read(buffer)
      if (!bytesRead) break
      digest.update(buffer.subarray(0, bytesRead))
    }
    if (durable) await file.sync()
    if (digest.digest('hex') !== expected.sha || !sameFile(await file.stat({ bigint: true })) || !sameFile(await checkedFile(path))) {
      throw Error('Integridad: SHA o identidad del artefacto distinto.')
    }
  } finally { await file.close() }
}
async function readJson(workspace: string, parts: readonly string[]): Promise<unknown | undefined> {
  const dir = await dirs(workspace, parts).catch((error: unknown) => {
    if (!missing(error)) throw error
    return undefined
  })
  if (!dir) return undefined
  const path = join(dir, 'manifest.json')
  const info = await checkedFile(path).catch((error: unknown) => {
    if (!missing(error)) throw error
    throw Error('Directorio de recibo desconocido o incompleto.')
  })
  if (info.size > 65536n) throw Error('Recibo demasiado grande.')
  const fd = await open(path, 'r')
  try {
    const opened = await fd.stat({ bigint: true })
    if (opened.ino !== info.ino || opened.dev !== info.dev || opened.nlink !== 1n || opened.size !== info.size) {
      throw Error('Archivo de recibo cambió durante la lectura.')
    }
    return JSON.parse(await fd.readFile('utf8')) as unknown
  } finally { await fd.close() }
}
async function flushDir(path: string) {
  // Windows does not expose directory fsync through the Node file API.
  if (process.platform === 'win32') return
  const fd = await open(path, 'r')
  try { await fd.sync() } finally { await fd.close() }
}
async function seal(workspace: string, parent: readonly string[], name: string, payload: object) {
  const dir = await dirs(workspace, parent, true)
  const temp = join(dir, '.stage-' + randomUUID())
  const file = join(temp, 'manifest.json')
  const body = JSON.stringify(payload)
  const existing = await readJson(workspace, [...parent, name])
  if (existing !== undefined) {
    if (JSON.stringify(existing) !== body) throw Error('Ya existe otro recibo inmutable para este intento u ordinal.')
    return
  }
  await mkdir(temp)
  try {
    const fd = await open(file, 'wx', 0o600)
    try { await fd.writeFile(body); await fd.sync() }
    finally { await fd.close() }
    await flushDir(temp)
    try {
      // Publishing a nonempty directory prevents overwriting a committed nonempty
      // receipt on either Windows or POSIX; readers never see partial JSON.
      await rename(temp, join(dir, name))
      await flushDir(dir)
    } catch (error) {
      const prior = await readJson(workspace, [...parent, name])
      if (prior === undefined) throw error
      if (JSON.stringify(prior) !== body) throw Error('Ya existe otro recibo inmutable para este intento u ordinal.')
    }
  } finally {
    await unlink(file).catch(() => {})
    await rmdir(temp).catch(() => {})
  }
}

const namespace = 'h3-receipts-v1'
const attempt = (attemptId: string) => [namespace, 'attempts', attemptId]
const ledger = (planSha: string) => [namespace, 'accepted', planSha]
const receipt = (candidate: H3Candidate): CandidateReceipt => ({ candidate, candidateSha: hash(JSON.stringify(candidate)) })
const terminal = (record: CandidateReceipt): AcceptedReceipt => ({ ...record, acceptanceSha: hash(JSON.stringify(record)) })
const verified = (value: unknown): value is Checks => !!value && typeof value === 'object'
  && exactKeys(value, ['decision', 'picture', 'voice', 'clocks'])
  && 'decision' in value && value.decision === 'verified' && 'picture' in value && value.picture === true
  && 'voice' in value && value.voice === true && 'clocks' in value && value.clocks === true

/**
 * Manage one local H3 receipt namespace. The caller is responsible for
 * exclusive ownership of the workspace and trusted visual/audio verification.
 * @param workspace - Authorized local workspace, not a worker-supplied path.
 * @returns Exact-path candidate, rejection and atomic acceptance operations.
 */
export function createH3ReceiptStore(workspace: string) {
  const readCandidate = async (input: CandidateReceipt): Promise<CandidateReceipt> => {
    const canonicalReceipt = receipt(canonical(input.candidate))
    const stored = await readJson(workspace, [...attempt(canonicalReceipt.candidate.attemptId), 'candidate'])
    if (input.candidateSha !== canonicalReceipt.candidateSha || JSON.stringify(stored) !== JSON.stringify(canonicalReceipt)) {
      throw Error('Recibo de candidato ausente o alterado.')
    }
    return canonicalReceipt
  }
  const verifyBytes = async (candidate: H3Candidate, durable = false) => {
    const dir = await dirs(workspace, attempt(candidate.attemptId))
    await verifyArtifact(join(dir, 'video.mp4'), candidate.video, durable)
    await verifyArtifact(join(dir, 'av.safetensors'), candidate.latent, durable)
  }
  const accepted = async (planSha: string, ordinal: number): Promise<AcceptedReceipt | undefined> => {
    if (typeof planSha !== 'string' || !sha.test(planSha) || !Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > 240) {
      throw Error('Identidad de recibo inválida.')
    }
    const raw = await readJson(workspace, [...ledger(planSha), String(ordinal)])
    if (raw === undefined) return undefined
    if (!raw || typeof raw !== 'object' || !('candidate' in raw) || !('candidateSha' in raw)) throw Error('Aceptación inválida.')
    const record = terminal(await readCandidate(raw as AcceptedReceipt))
    if (record.candidate.planSha !== planSha || record.candidate.ordinal !== ordinal || JSON.stringify(record) !== JSON.stringify(raw)
      || !verified(await readJson(workspace, [...attempt(record.candidate.attemptId), 'verdict']))) throw Error('Aceptación alterada.')
    await verifyBytes(record.candidate)
    return record
  }
  const verifyParent = async (candidate: H3Candidate) => {
    if (!candidate.parent) return
    const previous = await accepted(candidate.planSha, candidate.parent.ordinal)
    if (previous?.acceptanceSha !== candidate.parent.acceptanceSha) throw Error('Predecesor no aceptado para este plan.')
  }
  return {
    accepted,
    async recordCandidate(input: H3Candidate): Promise<CandidateReceipt> {
      const candidate = canonical(input)
      await verifyParent(candidate)
      await verifyBytes(candidate)
      const record = receipt(candidate)
      await seal(workspace, attempt(candidate.attemptId), 'candidate', record)
      return record
    },
    async reject(input: CandidateReceipt, reason: string): Promise<void> {
      const record = await readCandidate(input)
      if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) throw Error('Motivo de rechazo inválido.')
      await seal(workspace, attempt(record.candidate.attemptId), 'verdict', { decision: 'rejected', reason } satisfies Verdict)
    },
    async accept(input: CandidateReceipt, verify: (candidate: CandidateReceipt) => Promise<Checks>): Promise<AcceptedReceipt> {
      const record = await readCandidate(input)
      const { candidate } = record
      const previous = await accepted(candidate.planSha, candidate.ordinal)
      if (previous) {
        if (previous.candidateSha === record.candidateSha) return previous
        throw Error('Otra toma ya fue aceptada para este ordinal.')
      }
      await verifyParent(candidate)
      await verifyBytes(candidate)
      const prior = await readJson(workspace, [...attempt(candidate.attemptId), 'verdict'])
      if (prior !== undefined && !verified(prior)) throw Error('Candidato rechazado o veredicto inválido.')
      const verdict = prior ?? await verify(record)
      if (!verified(verdict)) throw Error('Verificación visual, de voz o reloj incompleta.')
      await readCandidate(record)
      await verifyBytes(candidate, true)
      await flushDir(await dirs(workspace, attempt(candidate.attemptId)))
      await seal(workspace, attempt(candidate.attemptId), 'verdict', verdict)
      const output = terminal(record)
      await seal(workspace, ledger(candidate.planSha), String(candidate.ordinal), output)
      return output
    },
  }
}
