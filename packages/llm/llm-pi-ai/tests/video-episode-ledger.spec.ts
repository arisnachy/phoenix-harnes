import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'

import { advanceStoredEpisode, currentEpisode, readStoredEpisodeStatus } from '../src/video-episode-ledger.ts'
import { readStoryBible } from '../src/story-bible-sqlite.ts'
import { rememberSeriesCharacter } from '../src/series-character-refs.ts'

const key = { seriesId: 'aventura', episode: 1 }
const nativeAudio = { language: 'Spanish', voice: 'Adult Dominican narrator', soundscape: 'Quiet wind', music: 'N/A' }
const draft = {
  cast: 'Ana, exploradora de capa violeta, voz dominicana.',
  imagePrompt: 'Ana al pie de las montañas',
  videoPrompt: 'Una aventura de Ana',
  scenes: ['Ana cruza el puente', 'Ana llega a la casa'],
  dialogue: ['Ya voy', 'Llegamos'],
  nativeAudio,
  durationSeconds: 25,
}
const mp4 = Buffer.from([0, 0, 0, 12, 102, 116, 121, 112, 105, 115, 111, 109])
const stop = new AbortController().signal
const fail = async () => { throw new Error('Unexpected renderer call') }

it('restores the complete plan by episode ID and publishes one finished file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-'))
  try {
    expect(await readStoredEpisodeStatus(root, key)).toBeUndefined()
    await expect(lstat(join(root, '.artifacts'))).rejects.toMatchObject({ code: 'ENOENT' })
    const incomplete = await advanceStoredEpisode(root, key, draft, stop, async (plan) => {
      expect(plan.scenes).toEqual(draft.scenes)
      expect(plan.dialogue).toEqual(draft.dialogue)
      expect(plan.series.cast).toBe(draft.cast)
      return { completed: 1, total: 2 }
    })
    expect(incomplete).toMatchObject({ state: 'pending', completed: 1, total: 2, durationSeconds: 25,
      lastCompletedScene: draft.scenes[0], nextScene: draft.scenes[1] })
    const seriesFolder = join(root, '.artifacts', 'series', 'show-' + key.seriesId)
    expect((await readStoryBible(seriesFolder,key.seriesId))?.episodes[0]).toMatchObject({
      completed: 1, revision: 1, status: 'rendering',
    })
    expect(await readStoredEpisodeStatus(root, key)).toEqual(incomplete)
    await expect(advanceStoredEpisode(root, key, { ...draft, videoPrompt: 'Otro guion' }, stop, fail)).rejects.toThrow(/plan/)
    const complete = await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan.scenes).toEqual(draft.scenes)
      expect(plan.dialogue).toEqual(draft.dialogue)
      expect(plan.videoPrompt).toContain(draft.cast)
      return mp4
    })
    expect(complete).toMatchObject({ state: 'complete', completed: 2, total: 2, lastCompletedScene: draft.scenes[1] })
    expect(complete).not.toHaveProperty('nextScene')
    const story = await readStoryBible(seriesFolder,key.seriesId)
    expect(story?.episodes[0]).toMatchObject({ completed: 2, revision: 1, status: 'rendered-unreviewed' })
    expect(story?.approvedObservations).toEqual([])
    expect(story?.history).toHaveLength(3)
    expect(await readFile(complete.path!)).toEqual(mp4)
    expect(await advanceStoredEpisode(root, key, undefined, stop, fail)).toEqual(complete)
    expect(await readStoredEpisodeStatus(root, key)).toEqual(complete)
    expect(await readdir(join(root, '.artifacts', 'generated-videos'))).toHaveLength(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps the dialogue verification warning alongside a completed episode and after resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-warning-'))
  try {
    const master = join(root, 'master.mp4')
    await writeFile(master, mp4)
    const finishWarning = 'El video está montado; no se pudo confirmar el diálogo de la toma 2.'
    const result = await advanceStoredEpisode(root, key, draft, stop,
      async () => ({ completed: 2, total: 2, master, finishWarning }), { finish: true })
    expect(result).toMatchObject({ state: 'complete', completed: 2, finishWarning })
    expect(await readStoredEpisodeStatus(root, key)).toEqual(result)
    expect(await advanceStoredEpisode(root, key, undefined, stop, fail)).toEqual(result)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reuses the written series canon in a new episode and rejects invalid shot plans before writing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-'))
  try {
    await expect(advanceStoredEpisode(root, key, { ...draft, scenes: ['una toma sola'] }, stop, fail)).rejects.toThrow(/toma/)
    await expect(lstat(join(root, '.artifacts'))).rejects.toMatchObject({ code: 'ENOENT' })
    await advanceStoredEpisode(root, key, draft, stop, async () => ({ completed: 1, total: 2 }))
    const next = { ...key, episode: 2 }
    const { cast: _cast, ...withoutCast } = draft
    const second = { ...withoutCast, videoPrompt: 'Otro episodio' }
    await advanceStoredEpisode(root, next, second, stop, async (plan) => {
      expect(plan.series.cast).toBe(draft.cast)
      return { completed: 1, total: 2 }
    })
    expect(await readStoredEpisodeStatus(root, next)).toMatchObject({ completed: 1, cast: draft.cast })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('preserves saved progress when a resumed shot is cancelled, then continues with the same plan', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-'))
  try {
    await advanceStoredEpisode(root, key, draft, stop, async () => ({ completed: 1, total: 2 }))
    const controller = new AbortController()
    const pending = advanceStoredEpisode(root, key, undefined, controller.signal, async (plan) => {
      expect(plan.scenes).toEqual(draft.scenes)
      controller.abort(new Error('paused between shots'))
      return mp4
    })
    await expect(pending).rejects.toThrow('paused between shots')
    expect(await readStoredEpisodeStatus(root, key)).toMatchObject({ state: 'pending', completed: 1 })
    await expect(lstat(join(root, '.artifacts', 'generated-videos'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await advanceStoredEpisode(root, key, undefined, stop, async () => mp4)).toMatchObject({ state: 'complete', completed: 2 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reuses the exact selected character PNG by alias when resuming', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-'))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/gqkAAAAASUVORK5CYII=', 'base64')
  try {
    await rememberSeriesCharacter(root, key.seriesId, { name: 'Ana', aliases: ['Exploradora'] }, png)
    const withCast = { ...draft, characters: ['exploradora'] }
    await advanceStoredEpisode(root, key, withCast, stop, async (plan) => {
      expect(plan.characterReferences).toEqual([{ name: 'Ana', png }])
      return { completed: 1, total: 2 }
    })
    await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan.characterReferences).toEqual([{ name: 'Ana', png }])
      return mp4
    })
    await expect(advanceStoredEpisode(root, { ...key, episode: 2 }, {
      ...draft, characters: ['Desconocido'],
    }, stop, fail)).rejects.toThrow(/personaje/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('finishes a 30 second episode in one request, retrying only a transient failed take', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-'))
  try {
    const attempts: number[] = []
    const finished = await advanceStoredEpisode(root, key, { ...draft, durationSeconds: 30 }, stop, async () => {
      const status = await readStoredEpisodeStatus(root, key)
      attempts.push(status?.completed ?? -1)
      if (attempts.length === 1) return { completed: 1, total: 2 }
      if (attempts.length === 2) throw Object.assign(new Error('Temporary busy file'), { code: 'EBUSY' })
      return mp4
    }, { finish: true })
    expect(attempts).toEqual([0, 1, 1])
    expect(finished).toMatchObject({ state: 'complete', completed: 2, total: 2, durationSeconds: 30 })
    expect(await readFile(finished.path!)).toEqual(mp4)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('stops on invalid progress rather than looping and keeps the last saved take', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-'))
  try {
    const partial = await advanceStoredEpisode(root, key, draft, stop, async () => ({ completed: 1, total: 2 }))
    await expect(advanceStoredEpisode(root, key, undefined, stop,
      async () => ({ completed: 1, total: 2 }), { finish: true })).rejects.toThrow(/toma 2.*progreso/i)
    expect(await readStoredEpisodeStatus(root, key)).toEqual(partial)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('preserves explicit native voice direction across a saved episode and resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-'))
  const nativeAudio = { language: 'Spanish', voice: 'an adult Dominican voice', soundscape: 'Quiet room tone.', music: 'N/A' }
  try {
    await advanceStoredEpisode(root, key, { ...draft, nativeAudio }, stop, async () => ({ completed: 1, total: 2 }))
    await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan.nativeAudio).toEqual(nativeAudio)
      return mp4
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([true, false])('requires native audio before resuming unverified saved dialogue (published: %s)', async (published) => {
  const root = await mkdtemp(join(tmpdir(), 'h3-legacy-episode-'))
  try {
    const original = await advanceStoredEpisode(root, key, draft, stop,
      async () => published ? mp4 : ({ completed: 1, total: 2 }))
    const ledger = join(root, '.artifacts', 'series', 'show-aventura', 'episode-1.json')
    const raw = JSON.parse(await readFile(ledger, 'utf8')) as { draft: Partial<typeof draft> }
    delete raw.draft.nativeAudio
    await writeFile(ledger, JSON.stringify(raw))
    const before = await readFile(ledger)
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail)).rejects.toThrow(/audio nativo/u)
    expect(await readFile(ledger)).toEqual(before)
    const status = await readStoredEpisodeStatus(root, key)
    expect(status).toMatchObject({ state: 'pending', completed: 0, requiresNativeAudio: true })
    expect(status).not.toHaveProperty('path')
    const repaired = await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan.nativeAudio).toEqual(nativeAudio)
      expect(plan.dialogue).toEqual(draft.dialogue)
      expect(plan.scenes).toEqual(draft.scenes)
      expect(plan.series.cast).toBe(draft.cast)
      return mp4
    }, { legacyAudio: nativeAudio })
    expect(repaired).toMatchObject({ state: 'complete', completed: 2 })
    expect(repaired.path).not.toEqual(original.path)
    if (original.path !== undefined) expect(await readFile(original.path)).toEqual(mp4)
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail, { legacyAudio: nativeAudio }))
      .rejects.toThrow(/ya tiene audio nativo/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('finds a pending episode across sessions without knowing its number', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-series-state-'))
  try {
    expect(await currentEpisode(root, key.seriesId)).toBeUndefined()
    const second = { ...key, episode: 2 }
    await advanceStoredEpisode(root, key, draft, stop, async () => ({ completed: 1, total: 2 }))
    await advanceStoredEpisode(root, second, draft, stop, async () => ({ completed: 1, total: 2 }))
    expect(await currentEpisode(root, key.seriesId)).toMatchObject({ episode: 1, completed: 1, nextScene: draft.scenes[1] })
    await advanceStoredEpisode(root, key, undefined, stop, async () => mp4)
    expect(await currentEpisode(root, key.seriesId)).toMatchObject({ episode: 2, state: 'pending' })
    await advanceStoredEpisode(root, second, undefined, stop, async () => mp4)
    expect(await currentEpisode(root, key.seriesId)).toMatchObject({ episode: 2, state: 'complete' })
    await expect(currentEpisode(root, '../other')).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


it('rejects a two-speaker shot before saving an episode', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-invalid-shot-'))
  try {
    await expect(advanceStoredEpisode(root, key, {
      ...draft, scenes: ['[speaker: Ana] [speaker: Luis] They cross the bridge.', 'They arrive.'],
    }, stop, fail)).rejects.toThrow(/Toma 1.*hablante/)
    expect(await readStoredEpisodeStatus(root, key)).toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('repairs a blocked episode with no verified shots without changing its cast or voice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-repair-shot-'))
  try {
    await expect(advanceStoredEpisode(root, key, draft, stop, fail)).rejects.toThrow('Unexpected renderer call')
    const file = join(root, '.artifacts', 'series', 'show-' + key.seriesId, 'episode-1.json')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.draft.scenes[0] = '[speaker: Ana] [speaker: Luis] They cross the bridge.'
    await writeFile(file, JSON.stringify(saved))
    expect(await readStoredEpisodeStatus(root, key)).toMatchObject({ blockedShot: expect.stringMatching(/Toma 1.*hablante/) })
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail)).rejects.toThrow(/repairShots/)
    const repairShots = { scenes: ['[speaker: Ana] She crosses the bridge.', 'They arrive.'], dialogue: draft.dialogue }
    const next = await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan).toMatchObject({ durationSeconds: draft.durationSeconds, nativeAudio, ...repairShots, series: { cast: draft.cast } })
      return { completed: 1, total: 2 }
    }, { repairShots })
    expect(next).toMatchObject({ completed: 1, total: 2 })
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail, { repairShots })).rejects.toThrow(/tomas verificadas/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('saves a six-second episode with two explicit native shots and publishes both', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-short-'))
  const short = { ...draft, durationSeconds: 6, dialogue: ['Ya casi', ''] }
  try {
    const pending = await advanceStoredEpisode(root, key, short, stop, async (plan) => {
      expect(plan).toMatchObject({ durationSeconds: 6, scenes: short.scenes, dialogue: short.dialogue })
      return { completed: 1, total: 2 }
    })
    expect(pending).toMatchObject({ completed: 1, total: 2 })
    expect(await advanceStoredEpisode(root, key, undefined, stop, async () => mp4))
      .toMatchObject({ state: 'complete', completed: 2, total: 2 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rotates the lease for a 300-second episode, keeps every shot across cancellation and publishes exactly once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-lease-'))
  try {
    const total = 20
    const longEpisode = {
      ...draft, durationSeconds: 300, dialogue: Array.from({ length: total }, () => ''),
      scenes: Array.from({ length: total }, (_, i) => 'Ana recorre el pueblo. Plano ' + (i + 1)),
    }
    const shots: number[] = []
    let time = 0
    const options = { finish: true, leaseBudgetMs: 90, monotonicNow: () => time }
    const renderer = async () => {
      const before = await readStoredEpisodeStatus(root, key)
      const next = (before?.completed ?? 0) + 1
      if (next > total || shots.includes(next)) throw new Error('Duplicate or out-of-order rendering')
      shots.push(next)
      time += 45
      return next === total ? mp4 : { completed: next, total }
    }
    let status = await advanceStoredEpisode(root, key, longEpisode, stop, renderer, options)
    expect(status).toMatchObject({ completed: 2, total, state: 'pending', durationSeconds: 300, leaseYielded: true })
    expect(await readStoredEpisodeStatus(root, key)).toMatchObject({ completed: 2, state: 'pending' })
    expect(await readStoredEpisodeStatus(root, key)).not.toHaveProperty('leaseYielded')
    const controller = new AbortController()
    await expect(advanceStoredEpisode(root, key, undefined, controller.signal, async () => {
      controller.abort(new Error('night interrupted'))
      return { completed: 3, total }
    }, options)).rejects.toThrow('night interrupted')
    expect(await readStoredEpisodeStatus(root, key)).toMatchObject({ completed: 2, state: 'pending' })
    for (let completed = 4; completed <= total; completed += 2) {
      status = await advanceStoredEpisode(root, key, undefined, stop, renderer, options)
      expect(status.completed).toBe(completed)
    }
    expect(status).toMatchObject({ completed: total, state: 'complete' })
    expect(status).not.toHaveProperty('leaseYielded')
    expect(shots).toEqual(Array.from({ length: total }, (_, i) => i + 1))
    expect(await advanceStoredEpisode(root, key, undefined, stop, fail, options)).toEqual(status)
    expect(await readdir(join(root, '.artifacts', 'generated-videos'))).toHaveLength(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects 20 Singularity shots for 300s before GPU or persistence, then repairs the same zero-shot episode', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-singularity-repair-'))
  const shots = (count: number) => Array.from({ length: count }, (_, i) => 'Ana explores view ' + (i + 1))
  const lines = (count: number, line = 'Ya voy') => Array.from({ length: count }, (_, i) => i === 0 ? line : '')
  const original = { ...draft, durationSeconds: 300, scenes: shots(20), dialogue: lines(20) }
  const repairShots = { scenes: shots(50), dialogue: lines(50) }
  const singularity = true
  try {
    await expect(advanceStoredEpisode(root, key, original, stop, fail, { singularity }))
      .rejects.toThrow(/SINGULARITY_SHOT_LIMIT.*durationSeconds=300.*scenes con 50.*dialogue con 50/)
    await expect(lstat(join(root, '.artifacts'))).rejects.toMatchObject({ code: 'ENOENT' })

    // Reproduce a legacy reservation made before host rejected the incompatible GPU request.
    await expect(advanceStoredEpisode(root, key, original, stop, fail)).rejects.toThrow('Unexpected renderer call')
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail, { repairShots }))
      .rejects.toThrow(/Conserva el número de tomas/)
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail, { singularity,
      repairShots: { ...repairShots, dialogue: lines(50, 'Incorrecto') },
    })).rejects.toThrow(/diálogo literal/)
    expect(await readStoredEpisodeStatus(root, key)).toMatchObject({ completed: 0, total: 20 })

    const resumed = await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan).toMatchObject({
        ...repairShots, durationSeconds: 300, nativeAudio,
        series: { id: key.seriesId, episode: key.episode, cast: draft.cast },
      })
      return { completed: 1, total: 50 }
    }, { singularity, repairShots })
    expect(resumed).toMatchObject({ ...key, completed: 1, total: 50, durationSeconds: 300 })
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail, { singularity, repairShots }))
      .rejects.toThrow(/tomas verificadas/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('automatically reframes a saved 300s Singularity episode into fifty shots with exact speech and cuts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-auto-reframe-'))
  const spoken = 'La montaña nos guarda el camino.'
  const original = { ...draft, durationSeconds: 300,
    scenes: Array.from({ length: 20 }, (_, i) => (i === 0 ? '[cut] [speaker: Ana] ' : '') + 'Ana explores view ' + (i + 1) + '.'),
    dialogue: Array.from({ length: 20 }, (_, i) => i === 0 ? spoken : '') }
  try {
    await expect(advanceStoredEpisode(root, key, original, stop, fail)).rejects.toThrow('Unexpected renderer call')
    let timeline: string[] = []
    const progress = await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan).toMatchObject({ durationSeconds: 300, nativeAudio })
      expect(plan.scenes).toHaveLength(50)
      expect(plan.dialogue?.filter(Boolean)).toEqual([spoken])
      expect(plan.scenes.filter(s => s.startsWith('[cut]'))).toHaveLength(1)
      expect(plan.scenes.filter(s => s.includes('[speaker: Ana]'))).toHaveLength(1)
      expect(plan.scenes[plan.dialogue!.indexOf(spoken)]).toContain('[speaker: Ana]')
      expect(plan.scenes[0]).toMatch(/^\[cut\].*setup/)
      for (let i = 1; i <= 20; i++) expect(plan.scenes.some(s => s.includes('Ana explores view ' + i + '.'))).toBe(true)
      timeline = plan.scenes
      return { completed: 1, total: 50 }
    }, { singularity: true })
    expect(progress).toMatchObject({ completed: 1, total: 50, durationSeconds: 300 })
    await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan.scenes).toEqual(timeline)
      return { completed: 2, total: 50 }
    }, { singularity: true })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('leaves the saved episode and literal speech untouched when a line does not fit the 5–6s profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-reframe-speech-'))
  const spoken = 'Un dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis.'
  const original = { ...draft, dialogue: [spoken, ''] }
  const file = join(root, '.artifacts', 'series', 'show-' + key.seriesId, 'episode-1.json')
  try {
    await expect(advanceStoredEpisode(root, key, original, stop, fail)).rejects.toThrow('Unexpected renderer call')
    const saved = await readFile(file, 'utf8')
    await expect(advanceStoredEpisode(root, key, undefined, stop, fail, { singularity: true }))
      .rejects.toThrow(/SINGULARITY_REFRAME_REVIEW.*toma 1.*repairShots/)
    expect(await readFile(file, 'utf8')).toBe(saved)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps style and exact speaker voices across a strict series resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-episode-style-voice-'))
  const strict = {
    ...draft, scenes: ['Ana crosses the bridge. [speaker: Ana]', '[cut] A house. [speaker: Ana]'],
    visualStyle: 'Hand-drawn anime with cel shading, violet coat and ink outlines',
    speakerVoices: [{ speaker: 'Ana', voice: 'Young adult Dominican Spanish woman' }],
    speechQuality: 'verified-series' as const,
  }
  try {
    await expect(advanceStoredEpisode(root, key, { ...strict, scenes: ['Ana walks. [speaker: Stranger]', strict.scenes[1]!] }, stop, fail))
      .rejects.toThrow('hablante registrado')
    await expect(lstat(join(root, '.artifacts'))).rejects.toMatchObject({ code: 'ENOENT' })
    await advanceStoredEpisode(root, key, strict, stop, async (plan) => {
      expect(plan.visualStyle).toBe(strict.visualStyle)
      expect(plan.speakerVoices).toEqual(strict.speakerVoices)
      expect(plan.speechQuality).toBe('verified-series')
      return { completed: 1, total: 2 }
    })
    await advanceStoredEpisode(root, key, undefined, stop, async (plan) => {
      expect(plan.visualStyle).toBe(strict.visualStyle)
      expect(plan.speakerVoices).toEqual(strict.speakerVoices)
      expect(plan.speechQuality).toBe('verified-series')
      return mp4
    })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('stores actual typed series story and returns bounded planned context without mutating status reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-story-context-'))
  try {
    const storyDraft = {
      entities: [{ id:'ana',kind:'character' as const,name:'Ana' }],
      beats: [{ id:'beat-one',shot:1,storyTime:20,presentation:1 },{ id:'beat-two',shot:2,storyTime:10,presentation:2 }],
      versions: [{ entityId:'ana',attribute:'wardrobe' as const,storyTime:10,value:'violeta' }],
      facts: [{ id:'fact-one',text:'Ana conoce la casa',knownBy:['ana'],storyTime:20 }],
      obligations: [{ id:'mystery',setup:'La casa está vacía',resolution:null }],
    }
    await advanceStoredEpisode(root,key,{ ...draft,storyDraft },stop,async (plan) => {
      expect(plan).not.toHaveProperty('storyDraft')
      return { completed:1,total:2 }
    })
    const folder = join(root,'.artifacts','series','show-'+key.seriesId)
    const db = join(folder,'story-bible.sqlite')
    const before = await readFile(db)
    const saved = await readStoredEpisodeStatus(root,key)
    expect(saved?.storyContext).toMatchObject({ source:'planned-not-observed',status:'rendering',completed:1,story:storyDraft,truncated:false })
    expect(await readFile(db)).toEqual(before)
    expect((await currentEpisode(root,key.seriesId))?.storyContext).toEqual(saved?.storyContext)
    expect(await readFile(db)).toEqual(before)
    expect((await readStoryBible(folder,key.seriesId))?.approvedObservations).toEqual([])
  } finally { await rm(root,{ recursive:true,force:true }) }
})

it('persists exact accepted Host observations before advancing and resumes the same story revision',async()=>{
  const root=await mkdtemp(join(tmpdir(),'h3-evidence-resume-'))
  const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
  const acceptedRecord=(ordinal:number)=>{
    const candidate={ planSha:'a'.repeat(64),ordinal,video:{ sha:String(ordinal).repeat(64) },latent:{ sha:'b'.repeat(64) } }
    const candidateSha=hash(candidate),accepted={ candidate,candidateSha,acceptanceSha:hash({ candidate,candidateSha }) }
    const body={ version:1,source:'accepted-observation',accepted,retainedFrames:144,status:'unverified',sound:{ status:'unverified' } }
    return { ...body,receiptSha:hash(body) }
  }
  try{
    let revision=''
    const first=acceptedRecord(1)
    await advanceStoredEpisode(root,key,draft,stop,async (plan)=>{
      revision=plan.storyCheckpoint?.revisionSha??''
      expect(plan.storyCheckpoint?.completed).toBe(0)
      return { completed:1,total:2,storyEvidence:{ seriesId:key.seriesId,episode:1,revisionSha:revision,records:[first] } }
    })
    const folder=join(root,'.artifacts','series','show-'+key.seriesId)
    expect((await readStoryBible(folder,key.seriesId))?.observations).toHaveLength(1)
    await expect(advanceStoredEpisode(root,key,undefined,stop,async (plan)=>{
      expect(plan.storyCheckpoint).toEqual({ revisionSha:revision,completed:1 })
      return { completed:2,total:2,master:'never-used',storyEvidence:{ seriesId:key.seriesId,episode:1,
        revisionSha:'f'.repeat(64),records:[acceptedRecord(2)] } }
    })).rejects.toThrow(/revision/i)
    expect((await readStoredEpisodeStatus(root,key))?.completed).toBe(1)
    const master=join(root,'master.mp4')
    await writeFile(master,mp4)
    await advanceStoredEpisode(root,key,undefined,stop,async (plan)=>{
      expect(plan.storyCheckpoint).toEqual({ revisionSha:revision,completed:1 })
      return { completed:2,total:2,master,storyEvidence:{ seriesId:key.seriesId,episode:1,revisionSha:revision,
        records:[first,acceptedRecord(2)] } }
    })
    const saved=await readStoryBible(folder,key.seriesId)
    expect(saved?.observations.map(o=>o.status)).toEqual(['inconclusive','inconclusive'])
    expect(saved?.approvedObservations).toEqual([])
  }finally{await rm(root,{ recursive:true,force:true })}
})
