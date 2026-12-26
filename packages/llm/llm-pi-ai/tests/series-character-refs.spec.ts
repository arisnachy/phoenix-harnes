import { link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { rememberSeriesCharacter, recallSeriesCharacter } from '../src/series-character-refs.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/gqkAAAAASUVORK5CYII=', 'base64')

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'phoenix-series-cast-test-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('remembers the exact PNG and a stable ID by case-folded name and alias', async () => {
  const saved = await rememberSeriesCharacter(root, 'neon-city', { name: 'Áika', aliases: ['La Héroe'] }, png)
  expect(saved.id).toMatch(/^[a-f0-9]{64}$/)
  for (const selector of [' áIKA ', 'LA HÉROE', saved.id]) {
    const found = await recallSeriesCharacter(root, 'neon-city', selector)
    expect(found?.character.id).toBe(saved.id)
    expect(found?.png.equals(png)).toBe(true)
  }
  const repeated = await rememberSeriesCharacter(root, 'neon-city', { name: 'Áika', aliases: ['La Héroe'] }, png)
  expect(repeated).toEqual(saved)
})

it('isolates characters by series and workspace', async () => {
  const a = await rememberSeriesCharacter(root, 'neon-city', { name: 'Aika' }, png)
  const b = await rememberSeriesCharacter(root, 'new-world', { name: 'Aika' }, png)
  expect(a.id).not.toBe(b.id)
  expect(await recallSeriesCharacter(root, 'new-world', a.id)).toBeUndefined()
  expect(await recallSeriesCharacter(root, 'missing', 'Aika')).toBeUndefined()
})

it('does not allow duplicate aliases to make another character ambiguous', async () => {
  await rememberSeriesCharacter(root, 'neon-city', { name: 'Aika', aliases: ['La Héroe'] }, png)
  await expect(rememberSeriesCharacter(root, 'neon-city', { name: 'Noa', aliases: ['LA HÉROE'] }, png)).rejects.toThrow(/nombre|alias/)
  await expect(rememberSeriesCharacter(root, 'neon-city', { name: 'Aika', aliases: ['Otra'] }, png)).rejects.toThrow(/nombre|alias/)
})

it('rejects filesystem selectors, non-PNG references and linked artifact directories', async () => {
  await expect(recallSeriesCharacter(root, '../external', 'Aika')).rejects.toThrow()
  await expect(recallSeriesCharacter(root, 'neon-city', '../../secret.png')).rejects.toThrow()
  await expect(rememberSeriesCharacter(root, 'neon-city', { name: 'Aika' }, Buffer.from('not a png'))).rejects.toThrow(/PNG/)
  const external = await mkdtemp(join(tmpdir(), 'outside-series-cast-'))
  try {
    await symlink(external, join(root, '.artifacts'), 'junction')
    await expect(rememberSeriesCharacter(root, 'neon-city', { name: 'Aika' }, png)).rejects.toThrow(/ruta|carpeta/i)
  } finally {
    await rm(external, { recursive: true, force: true })
  }
})

it('rejects a reference replaced with an aliased hard link', async () => {
  const saved = await rememberSeriesCharacter(root, 'neon-city', { name: 'Aika' }, png)
  const path = join(root, '.artifacts', 'series', 'show-neon-city', 'characters', saved.id, 'reference.png')
  await link(path, join(root, 'second-link.png'))
  await expect(recallSeriesCharacter(root, 'neon-city', 'Aika')).rejects.toThrow(/segur|enlace/)
})

it('does not find another workspace even when the series slug and selector are identical', async () => {
  await rememberSeriesCharacter(root, 'neon-city', { name: 'Aika' }, png)
  const other = await mkdtemp(join(tmpdir(), 'other-series-cast-'))
  try {
    expect(await recallSeriesCharacter(other, 'neon-city', 'Aika')).toBeUndefined()
  } finally {
    await rm(other, { recursive: true, force: true })
  }
})

it('verifies the persisted reference checksum even when the PNG shape still matches', async () => {
  const saved = await rememberSeriesCharacter(root, 'neon-city', { name: 'Aika' }, png)
  const path = join(root, '.artifacts', 'series', 'show-neon-city', 'characters', saved.id, 'reference.png')
  const replacement = Buffer.from(png)
  replacement.writeUInt8(replacement.readUInt8(42) ^ 1, 42)
  await writeFile(path, replacement)
  await expect(recallSeriesCharacter(root, 'neon-city', 'Aika')).rejects.toThrow('Cambió la referencia')
})

it('does not commit a reference from a cancelled render', async () => {
  await expect(rememberSeriesCharacter(root, 'neon-city', { name: 'Aika' }, png, AbortSignal.abort()))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(await recallSeriesCharacter(root, 'neon-city', 'Aika')).toBeUndefined()
})

it('stores typed character views in the existing universal catalog and ties them to the exact approved base', async () => {
  const { stageSeriesVisualAsset, approveSeriesVisualAsset, listUniversalVisualAssets, readSeriesVisualDraft, UNIVERSAL_VISUAL_SCOPE } = await import('../src/series-character-refs.ts')
  const base = { seriesId: UNIVERSAL_VISUAL_SCOPE, kind: 'character' as const, name: 'Marco', version: 'v1' }
  const original = await stageSeriesVisualAsset(root, base, png)
  const ref = await approveSeriesVisualAsset(root, base, original.sha256)
  const view = { ...base, version: 'v1-profile-left' }
  const alternate = Buffer.from(png)
  alternate.writeUInt8(alternate.readUInt8(42) ^ 1, 42)
  const staged = await stageSeriesVisualAsset(root, view, alternate, undefined, ref.asset, 'profile-left')
  expect(staged).toMatchObject({ entityId: original.entityId, viewRole: 'profile-left', derivedFrom: { id: original.id, sha256: original.sha256 } })
  const durable = await readSeriesVisualDraft(root, view)
  expect(durable?.asset.viewRole).toBe('profile-left')
  expect(durable?.approved).toBe(false)
  const catalog = await listUniversalVisualAssets(root, 'Marco', 'character')
  expect(catalog.references.find(r => r.version === view.version)).toMatchObject({ viewRole: 'profile-left', status: 'draft', baseVersion: 'v1' })
  await expect(stageSeriesVisualAsset(root, { ...base, version: 'v1-reused' }, png, undefined, ref.asset, 'profile-left')).rejects.toThrow()
  await expect(stageSeriesVisualAsset(root, { ...base, name: 'Other', version: 'v1-profile-left' }, alternate, undefined, ref.asset, 'profile-left')).rejects.toThrow()
})
