/**
 * PHOENIX native token-prefix persistence, inspired by Hearth-LLM
 * (https://github.com/caporalCoder/hearth-llm, MIT).
 * Independent implementation: native token matching, zero generation and
 * authenticated isolated server. No network services or external package.
 * Explicit private lab only. Snapshots contain sensitive model-visible state.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, lstat, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const validCount = n => Number.isSafeInteger(n) && n > 0
const validTime = n => typeof n === 'number' && Number.isFinite(n) && n >= 0

export function nativeCommonPrefix(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)
    || !a.every(n => Number.isSafeInteger(n) && n >= 0)
    || !b.every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid native token evidence')
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return a.slice(0, i)
}

// Leave the token boundary around variable session identifiers for the
// live request, including incidental shared digits and tokenizer merges.
export function desktopPrefix(common) {
  return common.length >= 4096 ? common.slice(0, -16) : common
}

export function persistentPrefixId(runtimeIdentity, prefix) {
  return sha({ schema: 1, runtimeIdentity, prefixHash: sha(prefix), count: prefix.length })
}

export function verifyZeroGeneration(result, expected) {
  if (!validCount(expected) || result?.truncated !== false
    || result?.tokens_predicted !== 0 || result?.tokens_evaluated !== expected
    || !validTime(result?.timings?.prompt_ms)) {
    throw new Error('Zero-generation evaluation did not prove the complete native prefix')
  }
  return result.timings.prompt_ms
}

// Some runtimes sample once even at n_predict=0. The sampled token
// must never become part of the saved sequence (checked at slot save).
export function verifyPrefixEvaluation(result, expected, migrating = false) {
  const t = result?.timings
  if (validCount(expected) && result?.tokens_predicted === 1 && result.truncated === false
    && result.tokens_evaluated === expected && Number.isSafeInteger(t?.cache_n) && t.cache_n >= 0 && (migrating || t.cache_n === 0)
    && validCount(t.prompt_n) && t.prompt_n + t.cache_n === expected
    && t.predicted_n === 1 && validTime(t.prompt_ms)) return t.prompt_ms
  return verifyZeroGeneration(result, expected)
}

// A real desktop request appends session IDs, memory, skills and user input.
// Measure reuse against the invariant portion, never discard the dynamic tail.
function sufficientPrefix(common, total, live) {
  return common / total >= 0.95 || (live && common >= 4096 && common > total / 2)
}

export function verifyPrefixReuse(measured, common, total, live = false) {
  return validCount(common) && validCount(total) && common <= total
    && measured?.promptTokens === total && Number.isSafeInteger(measured.cached)
    && measured.cached >= Math.max(1, Math.floor((common - 1) * 0.95))
    && measured.cached <= common + 1 && sufficientPrefix(common, total, live)
}

async function regularFile(path) {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe AOT state file')
  return info
}

/** Build once and restore exact common native prefix across executions.
 * The caller supplies the same isolated, authenticated server lifecycle used
 * in the existing qualification lab. Only this opt-in lab retains snapshots.
 */
export async function preparePersistentPrefix({ slotDir, runtimeIdentity, start, stop,
  template, chat, input, nextInput, compaction, call, hashFile, verifyArtifacts, log, serve, desktopOnDemand = false }) {
  await mkdir(slotDir, { recursive: true, mode: 0o700 })
  const dirInfo = await lstat(slotDir)
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) throw new Error('Unsafe private AOT directory')
  const lock = join(slotDir, 'aot.lock')
  await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  let pending
  let manifestTemp
  let published
  let newManifest
  try {
    log({ phase: 'aot-start', privacy: 'local private unencrypted snapshot; use encrypted storage' })
    let server = await start()
    if (desktopOnDemand && serve && input === undefined && nextInput === undefined) {
      await verifyArtifacts()
      await serve({ server, prefix: [], nSaved: 0, onDemand: true })
      return { phase: 'desktop-stopped', hit: false, prefixTokens: 0, reuseVerified: false }
    }
    const a = [], b = []
    const first = await template(server, input, a)
    const second = await template(server, nextInput, b)
    let compilerEvidence
    if (compaction !== undefined) {
      const originalA = await template(server, compaction.originalInput)
      const originalB = await template(server, compaction.originalNext)
      compilerEvidence = { applied: compaction.applied, originalChars: compaction.originalChars,
        candidateChars: compaction.candidateChars, originalTokens: originalB.count, candidateTokens: second.count,
        qualityVerified: false }
      if (originalA.count <= first.count || originalB.count <= second.count) throw new Error('Compaction did not reduce actual native token counts')
      log({ phase: 'compiler-evidence', ...compilerEvidence })
    }
    const common = nativeCommonPrefix(a, b)
    const prefix = serve === undefined ? common : desktopPrefix(common)
    if (a.length !== first.count || b.length !== second.count
      || first.tokenSha256 === second.tokenSha256 || prefix.length < 1
      || prefix.length >= Math.min(a.length, b.length)
      || !sufficientPrefix(prefix.length, second.count, serve !== undefined)) {
      throw new Error('Two distinct real requests do not share a sufficiently long native prefix; stabilize input first')
    }
    const id = persistentPrefixId(runtimeIdentity, prefix)
    const bin = 'aot-' + id + '.bin'
    const manifest = join(slotDir, 'aot-' + id + '.json')
    let state
    try {
      const info = await regularFile(manifest)
      if (info.size > 64 * 1024) throw new Error('Oversized AOT manifest')
      state = JSON.parse(await readFile(manifest, 'utf8'))
      const blob = await regularFile(join(slotDir, bin))
      if (state.schema !== 1 || state.id !== id || state.prefixCount !== prefix.length
        || !validCount(state.nSaved) || state.nSaved < prefix.length - 1 || state.nSaved > prefix.length
        || state.bytes !== blob.size || state.sha256 !== await hashFile(join(slotDir, bin))) {
        throw new Error('AOT snapshot integrity mismatch; do not restore')
      }
    } catch (error) {
      if (serve === undefined && (error?.code !== 'ENOENT' || state !== undefined)) throw error
      if (serve !== undefined) {
        // Under the exclusive owner lock, retire broken regular files only.
        // Never ask the native engine to load an unverified blob.
        for (const path of [manifest, join(slotDir, bin)]) {
          try {
            await regularFile(path)
            await rename(path, path + '.invalid-' + randomBytes(8).toString('hex'))
            log({ phase: 'desktop-corrupt-cache-retired' })
          } catch (failure) { if (failure?.code !== 'ENOENT') throw failure }
        }
      }
      state = undefined
    }
    const hit = state !== undefined
    let prefillMs = null
    let saveMs = null
    let filename = bin
    if (!hit && desktopOnDemand && serve) {
      // Do not replay stale private conversations on a supervised cache miss.
      // The live gateway can recover compatible turns or evaluate live input.
      await verifyArtifacts()
      await serve({ server, prefix: [], nSaved: 0, onDemand: true })
      return { phase: 'desktop-stopped', hit: false, prefixTokens: 0, reuseVerified: false }
    }
    if (hit) {
      await verifyArtifacts()
    } else {
      // A previously qualified longer state may contain a native checkpoint
      // before the variable boundary. Never reuse its mismatching tail.
      let migrating = false
      if (prefix.length < common.length) {
        const oldId = persistentPrefixId(runtimeIdentity, common)
        const oldBase = 'aot-' + oldId
        try {
          const meta = join(slotDir, oldBase + '.json')
          if ((await regularFile(meta)).size > 65536) throw new Error('Invalid previous manifest')
          const old = JSON.parse(await readFile(meta, 'utf8'))
          const blob = join(slotDir, oldBase + '.bin')
          if (old.id === oldId && old.schema === 1 && old.nSaved === common.length
            && old.bytes === (await regularFile(blob)).size && old.sha256 === await hashFile(blob)) {
            const loaded = await call(server, '/slots/0?action=restore', { filename: oldBase + '.bin' })
            if (loaded.n_restored !== old.nSaved) throw new Error('Incomplete prior state')
            migrating = true
          }
        } catch (error) { if (error?.code !== 'ENOENT') throw error }
      }
      // Never prefill an approximate text prefix; use exact native token IDs.
      log({ phase: 'aot-prefill', tokens: prefix.length })
      const evaluated = await call(server, '/completion', {
        prompt: prefix, n_predict: 0, id_slot: 0, cache_prompt: true, stream: false,
      })
      prefillMs = verifyPrefixEvaluation(evaluated, prefix.length, migrating)
      filename = 'pending-' + randomBytes(16).toString('hex') + '.bin'
      pending = join(slotDir, filename)
      const saved = await call(server, '/slots/0?action=save', { filename })
      if (!validCount(saved?.n_saved) || saved.n_saved < prefix.length - 1 || saved.n_saved > prefix.length
        || (evaluated.tokens_predicted === 1 && saved.n_saved !== prefix.length)
        || !validCount(saved.n_written) || !validTime(saved.timings?.save_ms)) {
        throw new Error('AOT native slot did not save the exact zero-generation prefix')
      }
      saveMs = saved.timings.save_ms
      const info = await regularFile(pending)
      if (info.size !== saved.n_written) throw new Error('AOT snapshot byte count mismatch')
      state = { schema: 1, id, prefixCount: prefix.length, nSaved: saved.n_saved,
        bytes: info.size, sha256: await hashFile(pending) }
      await stop()
      await verifyArtifacts()
      server = await start()
      const check = []
      const repeat = await template(server, nextInput, check)
      if (repeat.tokenSha256 !== second.tokenSha256 || repeat.count !== second.count
        || persistentPrefixId(runtimeIdentity, check.slice(0, prefix.length)) !== id
        || await hashFile(pending) !== state.sha256) throw new Error('AOT restart identity mismatch')
    }
    // The live gateway verifies and restores the most recent compatible
    // turn. Keep the qualified base as a fallback, avoiding two slot loads.
    if (hit && desktopOnDemand && serve) {
      await serve({ server, prefix, filename: bin, nSaved: state.nSaved, baseBytes: state.bytes })
      return { phase: 'desktop-stopped', cacheId: id, hit, prefixTokens: prefix.length,
        snapshotBytes: state.bytes, restoreWallMs: 0, measured: null, reuseVerified: false }
    }
    const restoreStart = performance.now()
    const restored = await call(server, '/slots/0?action=restore', { filename })
    const restoreWallMs = performance.now() - restoreStart
    if (restored?.n_restored !== state.nSaved || !validCount(restored.n_read)
      || !validTime(restored.timings?.restore_ms)) throw new Error('Incomplete AOT slot restoration')
    // Manifests are published only after successful cross-process reuse.
    // The exact runtime, tokens, native file hash and restored length have
    // been checked again. Do not generate a response to a stale conversation.
    if (hit && serve !== undefined) {
      log({ phase: 'desktop-restored', prefixTokens: prefix.length, restoreWallMs })
      await serve({ server, prefix, filename: bin, nSaved: state.nSaved })
      return { phase: 'desktop-stopped', cacheId: id, hit, prefixTokens: prefix.length,
        snapshotBytes: state.bytes, restoreWallMs, measured: null, reuseVerified: false }
    }
    const measured = await chat(server, second, nextInput)
    const reuseVerified = verifyPrefixReuse(measured, prefix.length, second.count, serve !== undefined)
    // Do not retain a snapshot that only claims success in the restore API.
    // Qualification here is reuse only, not cognitive equivalence or TTFT.
    if (!hit && reuseVerified) {
      await stop()
      await rename(pending, join(slotDir, bin))
      pending = undefined
      published = join(slotDir, bin)
      manifestTemp = manifest + '.' + randomBytes(8).toString('hex') + '.tmp'
      await writeFile(manifestTemp, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
      await rename(manifestTemp, manifest)
      manifestTemp = undefined
      newManifest = manifest
    }
    if (reuseVerified && serve !== undefined) {
      // Hold the AOT lock until the live gateway shuts down. A newly
      // published snapshot was saved before stopping the qualification runner.
      if (!hit) server = await start()
      await verifyArtifacts()
      await serve({ server, prefix, filename: bin, nSaved: state.nSaved })
    }
    return { phase: 'aot-complete', cacheId: id, hit, prefixTokens: prefix.length,
      secondPromptTokens: second.count, prefillMs, saveMs, snapshotBytes: state.bytes,
      restoreWallMs, restoreMs: restored.timings.restore_ms, measured, reuseVerified,
      ...(compilerEvidence === undefined ? {} : { compilerEvidence }),
      note: 'Measured nonstreaming replay; no cold quality comparison, no production routing. Keep the private AOT directory on encrypted storage; delete it when no longer needed.' }
  } finally {
    // Retain the lock if process termination cannot be confirmed.
    await stop()
    {
      if (pending !== undefined) await rm(pending, { force: true }).catch(() => undefined)
      if (manifestTemp !== undefined) await rm(manifestTemp, { force: true }).catch(() => undefined)
      if (published !== undefined && newManifest === undefined) await rm(published, { force: true }).catch(() => undefined)
      await rm(lock, { force: true }).catch(() => undefined)
    }
  }
}
