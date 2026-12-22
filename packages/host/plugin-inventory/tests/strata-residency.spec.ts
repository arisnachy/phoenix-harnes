import { describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PathLike, RmOptions } from 'node:fs'
import { parseStrataExpertResidency, verifyStrataExpertResidency } from '../src/local-model/strata-residency.ts'

const failCleanup = vi.hoisted(() => ({ active: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    rm: (path: PathLike, options?: RmOptions) => failCleanup.active && typeof path === 'string' && path.includes('.json.')
      ? Promise.reject(new Error('test cleanup permission denied')) : fs.rm(path, options),
  }
})

const start = '[strata] 2026-12-21 22:32:54 engine started: strata.exe'
const disk = 'strata generate: not enough RAM for the expert arena (it needs 23.78 GiB): this run reads the experts from the file'
const resident = 'strata generate: expert arena: cudaHostRegister PORTABLE ok; using 4 KB pages'

describe('Strata resident expert recovery', () => {
  it('distinguishes a new successful RAM start from an old disk fallback', () => {
    expect(parseStrataExpertResidency([start, disk, start, resident].join('\n'))).toBe('resident')
    expect(parseStrataExpertResidency([start, resident, start, disk].join('\n'))).toBe('disk')
    expect(parseStrataExpertResidency('unrelated log')).toBe('unknown')
  })

  it('rejects silent degradation only for the same previously RAM-verified profile', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-strata-resident-'))
    try {
      await mkdir(join(root, '.strata-mcp'))
      const file = join(root, 'strata-qwen.log')
      await writeFile(file, [start, resident].join('\n'))
      expect(await verifyStrataExpertResidency(root, 'qwen', 'exact-profile')).toBe('resident')
      await writeFile(file, [start, disk].join('\n'))
      await expect(verifyStrataExpertResidency(root, 'qwen', 'exact-profile')).rejects.toThrow('resident RAM')
      expect(await verifyStrataExpertResidency(root, 'qwen', 'different-profile')).toBe('disk')
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

it('handles missing or empty logs, and a missing or malformed history marker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-strata-resident-empty-'))
  try {
    expect(await verifyStrataExpertResidency(root, 'qwen', undefined)).toBe('unknown')
    expect(await verifyStrataExpertResidency(root, 'qwen', 'profile')).toBe('unknown')
    await expect(verifyStrataExpertResidency(root, '../wrong', 'profile')).rejects.toThrow('variant')
    const file = join(root, 'strata-qwen.log')
    await writeFile(file, '')
    expect(await verifyStrataExpertResidency(root, 'qwen', 'profile')).toBe('unknown')
    await writeFile(file, start)
    expect(await verifyStrataExpertResidency(root, 'qwen', 'profile')).toBe('unknown')
    await writeFile(file, [start, resident].join('\n'))
    expect(await verifyStrataExpertResidency(root, 'qwen', 'profile')).toBe('resident')
    await mkdir(join(root, '.strata-mcp'))
    await writeFile(join(root, '.strata-mcp', 'phoenix-resident-qwen.json'), 'null')
    await writeFile(file, [start, 'strata generate: experts via mmap (not enough RAM)'].join('\n'))
    expect(await verifyStrataExpertResidency(root, 'qwen', 'profile')).toBe('disk')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('preserves an available resident model when only receipt cleanup fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-strata-resident-cleanup-'))
  try {
    await mkdir(join(root, '.strata-mcp'))
    await writeFile(join(root, 'strata-qwen.log'), [start, resident].join('\n'))
    failCleanup.active = true
    await expect(verifyStrataExpertResidency(root, 'qwen', 'profile')).resolves.toBe('resident')
  } finally {
    failCleanup.active = false
    await rm(root, { recursive: true, force: true })
  }
})
