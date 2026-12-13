import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, rename, rm, writeFile, statfs } from 'node:fs/promises'
import { join } from 'node:path'

// Only used while holding the private AOT directory lock. Token IDs are
// sensitive. Keep them inside the same protected directory as the KV data.
export async function turnCache(dir, identity, context) {
  const namespace = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const entries = []
  const path = name => join(dir, name)
  const inspect = async name => {
    const info = await lstat(path(name))
    if (!info.isFile() || info.nlink !== 1) throw new Error('Unsafe checkpoint')
    return info
  }
  const digest = async ({ filename, prefix, bytes, nSaved }) => {
    if ((await inspect(filename)).size !== bytes) throw new Error('Incomplete checkpoint')
    const hash = createHash('sha256').update(JSON.stringify([namespace, filename, prefix, bytes, nSaved]))
    for await (const chunk of createReadStream(path(filename), { highWaterMark: 1024 * 1024 })) hash.update(chunk)
    return hash.digest('hex')
  }
  for (const name of await readdir(dir).catch(() => [])) {
    if (!/^turn-v1-[a-f0-9]{32}\.bin\.json$/.test(name)) continue
    try {
      const info = await inspect(name)
      if (info.size > context * 12 + 1024) continue
      const state = JSON.parse(await readFile(path(name), 'utf8'))
      if (state.namespace !== namespace || state.filename + '.json' !== name
        || !Array.isArray(state.prefix) || !state.prefix.length || state.prefix.length >= context
        || !Number.isSafeInteger(state.nSaved) || state.nSaved < state.prefix.length || state.nSaved > context
        || !state.prefix.every(n => Number.isSafeInteger(n) && n >= 0)) continue
      entries.push({ ...state, time: info.mtimeMs })
    } catch { /* Ignore inaccessible or malformed local artifacts. */ }
  }
  entries.sort((a,b) => b.time - a.time)
  return {
    entries,
    async valid(entry) {
      try { return entry.sha256 === await digest(entry) } catch { return false }
    },
    async save(prefix, nativeSave, generated = false, opening = false) {
      const disk = await statfs(dir)
      if (disk.bavail * disk.bsize < (entries[0]?.bytes ?? 0) + 2 ** 30) return
      const filename = 'turn-v1-' + randomBytes(16).toString('hex') + '.bin'
      const meta = filename + '.json'
      try {
        const saved = await nativeSave(filename)
        if (!Number.isSafeInteger(saved?.n_saved) || saved.n_saved > context || saved.n_saved < prefix.length
          || (!generated && saved.n_saved !== prefix.length) || !(saved.n_written > 0)) throw new Error('Incomplete turn')
        const entry = { namespace, filename, prefix, opening, bytes: saved.n_written, nSaved: saved.n_saved }
        entry.sha256 = await digest(entry)
        await writeFile(path(meta + '.tmp'), JSON.stringify(entry), { flag: 'wx', mode: 0o600 })
        await rename(path(meta + '.tmp'), path(meta))
        entries.unshift(entry)
      } catch (error) {
        await rm(path(meta + '.tmp'), { force: true }).catch(() => {})
        await rm(path(filename), { force: true }).catch(() => {})
        throw error
      }
      // Retain the most recent fresh-session checkpoint alongside the
      // active dialogue. A long tool chain should not evict both baselines.
      const openingIndex = entries.findIndex(item => item.opening === true)
      if (openingIndex >= 3) entries.splice(2, 0, ...entries.splice(openingIndex, 1))
      for (const old of entries.splice(3)) {
        for (const suffix of ['.json', '']) await rm(path(old.filename + suffix), { force: true }).catch(() => {})
      }
    },
  }
}
