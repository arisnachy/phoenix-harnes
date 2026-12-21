import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

function receiptFile(root: string, model: string, home: string) {
  const key = createHash('sha256').update(JSON.stringify([root, model])).digest('hex')
  return join(home, 'media-receipts', key + '.json')
}

function homePath() {
  return resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'))
}

async function inspect(root: string, file: string) {
  const path = relative(root, await realpath(file))
  if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) throw Error('outside workspace')
  const info = await lstat(file)
  if (!info.isFile() || info.size === 0) throw Error('missing artifact')
  return { path, size: info.size, modified: info.mtimeMs, created: info.birthtimeMs }
}

/** Record only validated local outputs. Failure to cache a receipt must never trigger another render. */
export async function recordMediaProof(cwd: string, model: string, file: string, home = homePath()): Promise<void> {
  try {
    const root = await realpath(cwd)
    const proof = await inspect(root, file)
    const target = receiptFile(root, model, home)
    const folder = join(home, 'media-receipts')
    await mkdir(folder, { recursive: true, mode: 0o700 })
    if ((await lstat(folder)).isSymbolicLink()) return
    const temporary = target + '.' + randomUUID()
    try {
      await writeFile(temporary, JSON.stringify({ ...proof, model, checkedAt: new Date().toISOString() }),
        { flag: 'wx', mode: 0o600 })
      await rename(temporary, target)
    } finally {
      await unlink(temporary).catch(() => {})
    }
  } catch { /* A later status read remains unconfirmed. */ }
}

/** Evidence of a previous successful local output, not a current hardware readiness guarantee. */
export async function mediaProof(cwd: string | undefined, model: string, expected?: string, home = homePath()) {
  if (!cwd) return { generationVerified: false }
  try {
    const root = await realpath(cwd)
    const target = receiptFile(root, model, home)
    const info = await lstat(target)
    if (!info.isFile() || info.size > 8192) throw Error('invalid receipt')
    const proof = JSON.parse(await readFile(target, 'utf8'))
    if (proof.model !== model || typeof proof.path !== 'string' || isAbsolute(proof.path)
      || proof.path.split(sep).includes('..') || typeof proof.checkedAt !== 'string'
      || new Date(proof.checkedAt).toISOString() !== proof.checkedAt) throw Error('invalid receipt')
    const file = join(root, proof.path)
    if (expected && await realpath(expected) !== await realpath(file)) throw Error('different episode')
    const current = await inspect(root, file)
    if (current.path === proof.path && current.size === proof.size && current.modified === proof.modified
      && current.created === proof.created) return { generationVerified: true, lastVerifiedAt: proof.checkedAt as string }
  } catch { /* Missing or replaced files invalidate past evidence. */ }
  return { generationVerified: false }
}
