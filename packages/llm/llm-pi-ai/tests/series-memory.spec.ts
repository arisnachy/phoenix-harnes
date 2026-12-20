import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareEpisode } from '../src/video-generation.ts'

it('persists characters, rejects drift and keeps episodes inside the workspace', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'phoenix-show-'))
  try {
    const input = { seriesId: 'luna', episode: 1, imagePrompt: 'En el mar', videoPrompt: 'Navegando' }
    const cast = 'Luna, capa azul, voz grave'
    const first = await prepareEpisode(cwd, { ...input, cast })
    await first.record?.('a.mp4')
    const next = await prepareEpisode(cwd, { ...input, episode: 2 })
    expect(next.brief.imagePrompt).toContain(cast)
    expect(next.brief.videoPrompt).toContain(cast)
    await next.record?.('b.mp4')
    expect(await readdir(join(cwd, '.artifacts', 'series', 'show-luna'))).toHaveLength(3)
    await expect(prepareEpisode(cwd, { ...input, cast: 'Otra voz' })).rejects.toThrow('reparto')
    await expect(prepareEpisode(cwd, { ...input, seriesId: '../other' })).rejects.toThrow('inválido')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
