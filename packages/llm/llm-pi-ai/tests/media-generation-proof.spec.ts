import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mediaProof, recordMediaProof } from '../src/media-generation-proof.ts'

it('scopes recorded output to the workspace, model and exact file across reloads', async () => {
  const home = await mkdtemp(join(tmpdir(), 'media-proof-'))
  try {
    const root = join(home, 'workspace')
    await mkdir(root)
    const file = join(root, 'output.mp4')
    const other = join(root, 'other.mp4')
    await writeFile(file, 'fixture for file identity')
    await writeFile(other, 'different episode')
    const read = (model = 'h3', expected?: string) => mediaProof(root, model, expected, home)
    expect((await read()).generationVerified).toBe(false)
    await recordMediaProof(root, 'h3', file, home)
    expect(await read('h3', file)).toMatchObject({ generationVerified: true, lastVerifiedAt: expect.any(String) })
    expect((await read('qwen')).generationVerified).toBe(false)
    expect((await read('h3', other)).generationVerified).toBe(false)
    expect((await mediaProof(home, 'h3', undefined, home)).generationVerified).toBe(false)
    await writeFile(file, 'changed')
    expect((await read()).generationVerified).toBe(false)
    await recordMediaProof(root, 'h3', file, home)
    await rm(file)
    expect((await read()).generationVerified).toBe(false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
