import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkShotContinuity, type ShotContinuity } from './shot-continuity.js'

export interface SeriesProductionPlan {
  readonly characters: readonly { id: string; name: string; direction: string; voice: string }[]
  readonly locations: readonly { id: string; direction: string }[]
  readonly shots: readonly { characters: readonly string[]; location: string }[]
  readonly continuity?: readonly ShotContinuity[]
}
export interface ProductionAsset {
  readonly key: string
  readonly purpose: 'turnaround' | 'portrait' | 'location'
  readonly prompt: string
  readonly source?: Buffer
}
interface Stored {
  readonly plan: SeriesProductionPlan
  readonly assets: Readonly<Record<string, string>>
}
const active = new Set<string>()
const keyPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/u
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

function validate(plan: SeriesProductionPlan) {
  const text = (value: string) => typeof value === 'string' && value.trim().length > 0
    && value.length <= 1200 && !value.includes('\0')
  const keys = (items: readonly { id: string }[]) => items.every(x => keyPattern.test(x.id))
    && new Set(items.map(x => x.id)).size === items.length
  if (!plan || !Array.isArray(plan.characters) || !Array.isArray(plan.locations) || !Array.isArray(plan.shots)
    || plan.characters.length > 12 || !keys(plan.characters) || plan.locations.length < 1
    || plan.locations.length > 16 || !keys(plan.locations) || plan.shots.length < 1 || plan.shots.length > 240
    || plan.characters.some(c => !text(c.name) || !text(c.direction) || !text(c.voice))
    || plan.locations.some(l => !text(l.direction))) throw Error('Plan de producción de serie inválido.')
  const cast = new Set(plan.characters.map(x => x.id))
  const locations = new Set(plan.locations.map(x => x.id))
  if (plan.shots.some(shot => !locations.has(shot.location) || !Array.isArray(shot.characters)
    || shot.characters.length > 2 || new Set(shot.characters).size !== shot.characters.length
    || shot.characters.some((id: string) => !cast.has(id)))) throw Error('Referencias de toma inválidas.')
  if (plan.continuity !== undefined) {
    if (!Array.isArray(plan.continuity) || plan.continuity.length !== plan.shots.length
      || plan.continuity.some((shot: ShotContinuity, i: number) => {
        const selected = plan.shots[i]
        return !selected || selected.location !== shot.location || selected.characters.length !== shot.visible.length
          || shot.visible.some(id => !selected.characters.includes(id))
      })) throw Error('El reparto o escenario de referencias no coincide con la continuidad por toma.')
    checkShotContinuity(plan.continuity, plan.characters)
  }
}

function assets(plan: SeriesProductionPlan): ProductionAsset[] {
  return [
    ...plan.characters.flatMap((c): ProductionAsset[] => [
      { key: 'turnaround-' + c.id, purpose: 'turnaround',
        prompt: 'Character sheet: same one character, front, profile, back and three-quarter views. ' + c.direction },
      { key: 'portrait-' + c.id, purpose: 'portrait',
        prompt: 'Single clean three-quarter identity portrait of only this character, not a sheet or collage. ' + c.direction },
    ]),
    ...plan.locations.map((l): ProductionAsset => ({
      key: 'location-' + l.id, purpose: 'location', prompt: 'One empty establishing frame, no people. ' + l.direction,
    })),
  ]
}

async function folder(workspace: string, seriesId: string): Promise<string> {
  if (!keyPattern.test(seriesId)) throw Error('Serie inválida.')
  let current = await realpath(workspace)
  for (const part of ['.artifacts', 'series', 'show-' + seriesId, 'production-v1']) {
    const next = join(current, part)
    await mkdir(next).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
    const item = await lstat(next)
    if (!item.isDirectory() || item.isSymbolicLink() || await realpath(next) !== next) throw Error('Ruta de producción insegura.')
    current = next
  }
  return current
}

async function read(path: string, limit: number): Promise<Buffer | undefined> {
  const stat = await lstat(path).catch((error: unknown) => { if (missing(error)) return undefined; throw error })
  if (stat === undefined) return undefined
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit) throw Error('Archivo de producción inseguro.')
  return await readFile(path)
}

async function commit(path: string, bytes: Buffer) {
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
    await rename(temp, path)
  } finally { await unlink(temp).catch(() => {}) }
}

const pngLimit = 24 * 1024 * 1024
function png(bytes: Buffer) {
  if (bytes.length > pngLimit || bytes.length < 57 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a'
    || bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND') {
    throw Error('Qwen local no devolvió un PNG de referencia válido.')
  }
}

/**
 * Advance an explicitly opted-in series by at most one local Qwen asset.
 * Never modifies the episode ledger or falls back to another engine.
 */
export async function advanceSeriesProduction(workspace: string, seriesId: string, requested: SeriesProductionPlan | undefined,
  renderQwenLocal: (asset: ProductionAsset, signal: AbortSignal) => Promise<Buffer>, signal: AbortSignal) {
  signal.throwIfAborted()
  if (requested) validate(requested)
  const dir = await folder(workspace, seriesId)
  const lock = process.platform === 'win32' ? dir.toLowerCase() : dir
  if (active.has(lock)) throw Error('Ya se están preparando las referencias de esta serie.')
  active.add(lock)
  try {
    const file = join(dir, 'plan.json')
    const raw = await read(file, 2_000_000)
    const state = raw ? JSON.parse(raw.toString('utf8')) as Stored : requested ? { plan: requested, assets: {} } : undefined
    if (!state) throw Error('No hay producción guardada para esta serie.')
    validate(state.plan)
    if (requested && JSON.stringify(requested) !== JSON.stringify(state.plan)) throw Error('La serie ya tiene otro plan de producción.')
    if (!raw) await commit(file, Buffer.from(JSON.stringify(state)))
    if (!state.assets || typeof state.assets !== 'object' || Array.isArray(state.assets)) throw Error('Recibo de producción inválido.')
    const planAssets = assets(state.plan)
    const hashByKey = new Map(Object.entries(state.assets))
    const bytesByKey = new Map<string, Buffer>()
    for (const asset of planAssets) {
      const hash = hashByKey.get(asset.key)
      if (!hash) continue
      const bytes = await read(join(dir, asset.key + '.png'), pngLimit)
      if (!bytes || digest(bytes) !== hash) throw Error('La referencia de producción cambió o falta.')
      png(bytes)
      bytesByKey.set(asset.key, bytes)
    }
    const next = planAssets.find(asset => !bytesByKey.has(asset.key))
    if (next) {
      const assetPath = join(dir, next.key + '.png')
      const backup = await read(assetPath, pngLimit)
      const source = next.purpose === 'portrait' ? bytesByKey.get(next.key.replace(/^portrait-/u, 'turnaround-')) : undefined
      const bytes = backup ?? await renderQwenLocal(source ? { ...next, source } : next, signal)
      signal.throwIfAborted()
      png(bytes)
      if (!backup) await commit(assetPath, bytes)
      hashByKey.set(next.key, digest(bytes))
      await commit(file, Buffer.from(JSON.stringify({ plan: state.plan, assets: Object.fromEntries(hashByKey) })))
      bytesByKey.set(next.key, bytes)
    }
    return { ready: bytesByKey.size === planAssets.length, completed: bytesByKey.size, total: planAssets.length,
      shots: bytesByKey.size !== planAssets.length ? undefined : state.plan.shots.map(shot => ({
        characters: shot.characters.map(id => ({ id, png: bytesByKey.get('portrait-' + id) })),
        location: { id: shot.location, png: bytesByKey.get('location-' + shot.location) },
      })) }
  } finally { active.delete(lock) }
}

export interface PreparedShotReferences {
  readonly characters: readonly { id: string; png: Buffer }[]
  readonly location: { id: string; png: Buffer }
}

/**
 * Local opt-in boundary from Qwen checkpoints to a renderer that explicitly
 * handles both individual identity and location inputs. Never silently flatten
 * a prepared shot into a single group anchor.
 * @param workspace - Authorized workspace.
 * @param seriesId - Stable series key.
 * @param options - Requested plan, local two-reference renderer, and exact shot index.
 * @param signal - Cancellation shared by both production stages.
 * @returns Reference progress or the renderer's shot result.
 */
export async function runPreparedSeriesShot<T>(workspace: string, seriesId: string, options: {
  requested?: SeriesProductionPlan
  shot: number
  renderer: {
    supportsSeparateIdentityAndLocation: boolean
    draw: (asset: ProductionAsset, signal: AbortSignal) => Promise<Buffer>
    render: (shot: PreparedShotReferences, signal: AbortSignal) => Promise<T>
  }
}, signal: AbortSignal) {
  const { renderer, shot, requested } = options
  signal.throwIfAborted()
  if (!renderer.supportsSeparateIdentityAndLocation) {
    throw Error('El renderizador local no confirma referencias separadas de personaje y escenario.')
  }
  if (!Number.isSafeInteger(shot) || shot < 0 || (requested && shot >= requested.shots.length)) {
    throw Error('Toma fuera del plan de producción.')
  }
  if (requested?.shots.some(planShot => planShot.characters.length > 1)) {
    throw Error('Este flujo admite como máximo una referencia de personaje y una de escenario por toma.')
  }
  const progress = await advanceSeriesProduction(workspace, seriesId, requested, renderer.draw, signal)
  if (!progress.ready) return { stage: 'references' as const, completed: progress.completed, total: progress.total }
  const selected = progress.shots?.[shot]
  if (!selected?.location.png || selected.characters.length > 1) throw Error('Falta una referencia compatible para esta toma.')
  const characters = selected.characters.map((character) => {
    if (!character.png) throw Error('Falta el retrato individual para esta toma.')
    return { id: character.id, png: character.png }
  })
  signal.throwIfAborted()
  return { stage: 'rendered' as const,
    value: await renderer.render({ characters, location: { id: selected.location.id, png: selected.location.png } }, signal) }
}
