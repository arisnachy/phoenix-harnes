import { createHash } from 'node:crypto'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveLearnedAdapter } from '../src/local-model/learned-adapter.ts'

const fixture = vi.hoisted(() => ({ receiptPath: '' }))
vi.mock('@phoenix-ai/dsh-home-paths', () => ({ dshHomePath: () => fixture.receiptPath }))

describe('learned adapter integrity', () => {
  it('accepts the exact binary adapter and rejects a mismatched digest despite matching file metadata', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phoenix-learned-adapter-'))
    try {
      fixture.receiptPath = join(directory, 'receipt.json')
      const model = join(directory, 'base.gguf')
      const adapter = join(directory, 'adapter.gguf')
      const baseBytes = Buffer.from([0x47, 0x47, 0x55, 0x46])
      const adapterBytes = Buffer.from([0x00, 0x80, 0xfe, 0xff])
      await Promise.all([writeFile(model, baseBytes), writeFile(adapter, adapterBytes)])
      const fingerprint = async (file: string) => {
        const info = await stat(file)
        return { size: info.size, mtimeMs: Math.floor(info.mtimeMs) }
      }
      const receipt = {
        enabled: true, modelId: 'fixture-local', model, adapter,
        base: { cases: 8, passed: 6, seconds: 3 },
        candidate: { cases: 8, passed: 8, seconds: 3 },
        baseFingerprint: await fingerprint(model),
        adapterFingerprint: await fingerprint(adapter),
        baseSha256: createHash('sha256').update(baseBytes).digest('hex'),
        adapterSha256: createHash('sha256').update(adapterBytes).digest('hex'),
      }
      await writeFile(fixture.receiptPath, JSON.stringify(receipt))
      await expect(resolveLearnedAdapter('fixture-local', model)).resolves.toBe(adapter)
      await writeFile(fixture.receiptPath, JSON.stringify({ ...receipt, adapterSha256: '0'.repeat(64) }))
      await expect(resolveLearnedAdapter('fixture-local', model)).resolves.toBeUndefined()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
