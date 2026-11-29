import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareDflashDraft } from '../src/local-model/dflash-draft.js'
import { createLocalModelPaths } from '../src/local-model/paths.js'

describe('DFlash draft selection', () => {
  const paths = createLocalModelPaths(path.join(tmpdir(), 'phoenix-unused-dflash'))
  const qwen = 'qwen3.5-4b-q4-k-m'
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

  it('does not infer compatibility or download when disabled', async () => {
    const download = vi.fn()
    vi.stubGlobal('fetch', download)
    vi.stubEnv('PHOENIX_LOCAL_SPECULATION', 'auto')
    await expect(prepareDflashDraft(paths, 'qwen3.5-2b-ollama-q4-k-m', 16e9)).resolves.toBeUndefined()
    await expect(prepareDflashDraft(paths, 'gemma-4-e2b-it-q4-0', 16e9)).resolves.toBeUndefined()
    vi.stubEnv('PHOENIX_LOCAL_SPECULATION', 'off')
    await expect(prepareDflashDraft(paths, qwen, 16e9)).resolves.toBeUndefined()
    vi.stubEnv('PHOENIX_LOCAL_SPECULATION', 'ngram')
    await expect(prepareDflashDraft(paths, qwen, 16e9)).resolves.toBeUndefined()
    expect(download).not.toHaveBeenCalled()
  })

  it('preserves explicitly pinned manual drafts and rejects invalid digest or RAM', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'phoenix-dflash-'))
    try {
      const managed = createLocalModelPaths(root)
      await mkdir(managed.modelsDir)
      const file = path.join(managed.modelsDir, 'draft.gguf')
      const content = 'test draft fixture'
      await writeFile(file, content)
      vi.stubEnv('PHOENIX_LOCAL_SPECULATION', 'dflash')
      vi.stubEnv('PHOENIX_LOCAL_DFLASH_TARGET', qwen)
      vi.stubEnv('PHOENIX_LOCAL_DFLASH_DRAFT', 'draft.gguf')
      vi.stubEnv('PHOENIX_LOCAL_DFLASH_SHA256', createHash('sha256').update(content).digest('hex'))
      await expect(prepareDflashDraft(managed, qwen, 16e9)).resolves.toBe(file)
      await expect(prepareDflashDraft(managed, qwen, 1e9)).resolves.toBeUndefined()
      await expect(prepareDflashDraft(managed, 'another-model', 16e9)).resolves.toBeUndefined()
      vi.stubEnv('PHOENIX_LOCAL_DFLASH_SHA256', 'a'.repeat(64))
      await expect(prepareDflashDraft(managed, qwen, 16e9)).resolves.toBeUndefined()
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('automatically provisions only the pinned compatible draft and tolerates offline startup', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'phoenix-dflash-auto-'))
    try {
      const managed = createLocalModelPaths(root)
      await mkdir(managed.modelsDir)
      const download = vi.fn(async () => { throw new Error('offline') })
      vi.stubGlobal('fetch', download)
      vi.stubEnv('PHOENIX_LOCAL_SPECULATION', 'auto')
      await expect(prepareDflashDraft(managed, qwen, 5e9)).resolves.toBeUndefined()
      expect(download).not.toHaveBeenCalled()
      await expect(prepareDflashDraft(managed, qwen, 16e9)).resolves.toBeUndefined()
      expect(download).toHaveBeenCalledWith(
        expect.stringContaining('/resolve/62493ffc3bf3a1c2351afbebac8b73bcc52c103e/'),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
