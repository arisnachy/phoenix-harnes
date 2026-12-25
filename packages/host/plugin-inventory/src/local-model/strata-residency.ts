import { open, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export type ExpertResidency = 'resident' | 'disk' | 'unknown'

/** Inspect only the most recent engine startup; a previous fallback is not a current one. */
export function parseStrataExpertResidency(log: string): ExpertResidency {
  const lines = log.split(/\r?\n/u)
  const start = lines.findLastIndex(line => /^\[strata\].*engine started:/u.test(line))
  if (start < 0) return 'unknown'
  const current = lines.slice(start)
  if (current.some(line => /^strata generate: (?:not enough RAM for the expert arena|experts via mmap \(not enough RAM)/u.test(line))) return 'disk'
  if (current.some(line => /^strata generate: expert arena: cudaHostRegister PORTABLE ok/u.test(line))) return 'resident'
  return 'unknown'
}

function marker(root: string, id: string): string {
  if (!/^[a-zA-Z0-9_.-]{1,128}$/u.test(id)) throw new Error('Invalid Strata variant')
  return join(root, '.strata-mcp', 'phoenix-resident-' + id + '.json')
}

async function latestMode(root: string, id: string): Promise<ExpertResidency> {
  if (!/^[a-zA-Z0-9_.-]{1,128}$/u.test(id)) return 'unknown'
  try {
    const file = await open(join(root, 'strata-' + id + '.log'), 'r')
    try {
      const size = (await file.stat()).size
      const length = Math.min(size, 1024 * 1024)
      if (!length) return 'unknown'
      const b = Buffer.alloc(length)
      const { bytesRead } = await file.read(b, 0, length, size - length)
      return parseStrataExpertResidency(b.subarray(0, bytesRead).toString('utf8'))
    } finally { await file.close() }
  } catch { return 'unknown' }
}

/** Check whether this exact profile historically fit in RAM. Do not reject mmap
 * on smaller computers where a fully resident profile has never been verified. */
export async function verifyStrataExpertResidency(
  root: string, id: string, profileHash: string | undefined,
): Promise<ExpertResidency> {
  if (!profileHash) return 'unknown'
  const mode = await latestMode(root, id)
  const path = marker(root, id)
  if (mode === 'resident') {
    const temp = path + '.' + randomUUID()
    try {
      await writeFile(temp, JSON.stringify({ profileHash, mode }), { flag: 'wx', mode: 0o600 })
      await rename(temp, path)
    } catch { /* A missing historical marker does not prevent an available model. */ }
    finally { await rm(temp, { force: true }).catch(() => undefined) }
  }
  if (mode === 'disk') {
    let previous = false
    try {
      const value: unknown = JSON.parse(await readFile(path, 'utf8'))
      previous = typeof value === 'object' && value !== null
        && 'profileHash' in value && value.profileHash === profileHash && 'mode' in value && value.mode === 'resident'
    } catch { /* This profile was never verified to fit. */ }
    if (previous) throw new Error('Strata lost its resident RAM expert arena; release idle duplicate models and restart the same profile')
  }
  return mode
}
