import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Canonical cast identity and immutable reference fingerprint within a series. */
export interface SeriesCharacter {
  readonly id: string
  readonly name: string
  readonly aliases: readonly string[]
  readonly sha256: string
}

const digestPattern = /^[a-f0-9]{64}$/u
const maxRecords = 64
const maxPngBytes = 24 * 1024 * 1024
const writing = new Set<string>()
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function hash(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function label(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 120) throw new Error('Nombre o alias de personaje inválido.')
  const value = raw.trim().normalize('NFC').replace(/\s+/gu, ' ')
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'_-]*$/u.test(value) || digestPattern.test(value.toLowerCase())) {
    throw new Error('Nombre o alias de personaje inválido.')
  }
  return value
}

function normalized(value: string): string {
  return value.toLowerCase().normalize('NFC')
}

function aliasesOf(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 12) throw new Error('Alias de personaje inválido.')
  return raw.map(label)
}

function checkPng(png: Buffer): void {
  if (!Buffer.isBuffer(png) || png.length < 57 || png.length > maxPngBytes
    || !png.subarray(0, 8).equals(pngSignature) || png.readUInt32BE(8) !== 13
    || png.toString('ascii', 12, 16) !== 'IHDR'
    || ![png.readUInt32BE(16), png.readUInt32BE(20)].every(size => size > 0 && size <= 8192)
    || png.readUInt32BE(png.length - 12) !== 0
    || png.toString('ascii', png.length - 8, png.length - 4) !== 'IEND') {
    throw new Error('La referencia debe ser un PNG local válido.')
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function samePath(first: string, second: string): boolean {
  return process.platform === 'win32' ? first.toLowerCase() === second.toLowerCase() : first === second
}

async function safeDirectory(path: string): Promise<void> {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await realpath(path), path)) {
    throw new Error('Ruta de personaje insegura.')
  }
}

async function seriesFolder(workspace: string, seriesId: string, create: boolean): Promise<string | undefined> {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(seriesId)) throw new Error('Identificador de serie inválido.')
  let folder = await realpath(workspace)
  for (const part of ['.artifacts', 'series', 'show-' + seriesId, 'characters']) {
    folder = join(folder, part)
    if (create) {
      await mkdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
    }
    try { await safeDirectory(folder) } catch (error) {
      if (!create && isMissing(error)) return undefined
      throw error
    }
  }
  return folder
}

async function readOwned(path: string, maxBytes: number): Promise<Buffer> {
  const initial = await lstat(path)
  if (!initial.isFile() || initial.isSymbolicLink() || initial.nlink !== 1 || initial.size > maxBytes) {
    throw new Error('Archivo de personaje inseguro.')
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== initial.size || stat.dev !== initial.dev || stat.ino !== initial.ino
      || !samePath(await realpath(path), path)) throw new Error('Archivo de personaje inseguro.')
    const content = Buffer.alloc(stat.size + 1)
    let read = 0
    while (read < content.length) {
      const block = await handle.read(content, read, content.length - read, read)
      if (block.bytesRead === 0) break
      read += block.bytesRead
    }
    if (read !== stat.size) throw new Error('Cambió el archivo de personaje durante la lectura.')
    return content.subarray(0, read)
  } finally {
    await handle.close()
  }
}

function key(folder: string, name: string): string {
  const location = process.platform === 'win32' ? folder.toLowerCase() : folder
  return hash(JSON.stringify([location, normalized(name)]))
}

async function cards(folder: string): Promise<SeriesCharacter[]> {
  const ids = (await readdir(folder)).filter(entry => digestPattern.test(entry))
  if (ids.length > maxRecords) throw new Error('El reparto de la serie excede el límite.')
  return Promise.all(ids.map(async (id) => {
    const dir = join(folder, id)
    await safeDirectory(dir)
    const value = JSON.parse((await readOwned(join(dir, 'card.json'), 8192)).toString('utf8')) as Record<string, unknown>
    const name = label(value.name)
    const aliases = aliasesOf(value.aliases)
    if (value.id !== id || key(folder, name) !== id || typeof value.sha256 !== 'string' || !digestPattern.test(value.sha256)) {
      throw new Error('Ficha de personaje insegura.')
    }
    return { id, name, aliases, sha256: value.sha256 }
  }))
}

function matches(card: SeriesCharacter, selector: string): boolean {
  return card.id === selector || [card.name, ...card.aliases].some(name => normalized(name) === selector)
}

async function cleanup(path: string): Promise<void> {
  // Only remove this call's private, constant-named stage files.
  for (const file of ['card.json', 'reference.png']) {
    await unlink(join(path, file)).catch((error: unknown) => { if (!isMissing(error)) throw error })
  }
  await rmdir(path)
}

/**
 * Commit an exact Qwen-produced PNG and its immutable cast identity.
 * @param workspace - Trusted workspace root from the current authorized session.
 * @param seriesId - Existing or new local series slug; never a path.
 * @param character - User-approved name and optional lookup aliases.
 * @param png - Actual renderer bytes from the local Qwen backend, never a caller-supplied filename.
 * @param signal - Cancels creation before the staged cast record is committed.
 * @returns Stable cast record, reusing an identical previously committed registration.
 */
export async function rememberSeriesCharacter(
  workspace: string, seriesId: string,
  character: { readonly name: string; readonly aliases?: readonly string[] }, png: Buffer, signal?: AbortSignal,
): Promise<SeriesCharacter> {
  signal?.throwIfAborted()
  checkPng(png)
  const bytes = Buffer.from(png)
  const name = label(character.name)
  const aliases = aliasesOf(character.aliases ?? [])
  const keys = [name, ...aliases].map(normalized)
  if (new Set(keys).size !== keys.length) throw new Error('Nombre o alias de personaje repetido.')
  const folder = await seriesFolder(workspace, seriesId, true)
  if (folder === undefined) throw new Error('Falta la carpeta de personajes.')
  if (writing.has(folder)) throw new Error('Ya se está guardando un personaje en esta serie.')
  writing.add(folder)
  try {
    const saved = await cards(folder)
    const record = { id: key(folder, name), name, aliases, sha256: hash(bytes) }
    const conflicts = saved.filter(card => keys.some(alias => matches(card, alias)))
    if (conflicts.length === 1 && JSON.stringify(conflicts[0]) === JSON.stringify(record)) {
      const previous = await recallSeriesCharacter(workspace, seriesId, record.id)
      if (previous !== undefined) return previous.character
    }
    if (conflicts.length > 0) throw new Error('El nombre o alias ya tiene una referencia en esta serie.')
    if (saved.length >= maxRecords) throw new Error('El reparto de la serie excede el límite.')
    const stage = join(folder, '.stage-' + randomUUID())
    await mkdir(stage, { mode: 0o700 })
    let committed = false
    try {
      await writeFile(join(stage, 'reference.png'), bytes, { flag: 'wx', mode: 0o600, ...(signal === undefined ? {} : { signal }) })
      await writeFile(join(stage, 'card.json'), JSON.stringify(record), { flag: 'wx', mode: 0o600, ...(signal === undefined ? {} : { signal }) })
      await safeDirectory(folder)
      signal?.throwIfAborted()
      await rename(stage, join(folder, record.id))
      committed = true
      return record
    } finally {
      if (!committed) await cleanup(stage)
    }
  } finally {
    writing.delete(folder)
  }
}

/**
 * Resolve a character in a workspace without interpreting any selector as a filename.
 * @param workspace - Trusted workspace root from the current authorized session.
 * @param seriesId - Series slug; never a path.
 * @param selector - A cast ID, case-insensitive display name, or registered alias.
 * @returns Validated exact PNG bytes from the selected series, or undefined if absent.
 */
export async function recallSeriesCharacter(workspace: string, seriesId: string, selector: string) {
  const clean = selector.trim()
  const lookup = digestPattern.test(clean.toLowerCase()) ? clean.toLowerCase() : normalized(label(clean))
  const folder = await seriesFolder(workspace, seriesId, false)
  if (folder === undefined) return undefined
  const [character, ambiguous] = (await cards(folder)).filter(card => matches(card, lookup))
  if (ambiguous !== undefined) throw new Error('Nombre o alias de personaje ambiguo.')
  if (character === undefined) return undefined
  const png = await readOwned(join(folder, character.id, 'reference.png'), maxPngBytes)
  checkPng(png)
  if (hash(png) !== character.sha256) throw new Error('Cambió la referencia guardada del personaje.')
  return { character, png }
}
