import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'
import { localH3ContinuousBed, localH3FinishPlan, localH3MotionFlags, produce, resolveH3SpeakerVoice, shotLengths } from '../src/local-h3-production.js'

it('keeps a single timeline for shorts and hour-long productions', () => {
  expect(shotLengths(6, 2)).toEqual([3, 3])
  expect(shotLengths(9, 2)).toEqual([5, 4])
  expect(shotLengths(6)).toEqual([6])
  expect(shotLengths(16)).toEqual([11, 5])
  expect(shotLengths(60)).toEqual([15, 15, 15, 15])
  expect(shotLengths(3600)).toHaveLength(240)
  expect(() => shotLengths(4)).toThrow()
  for (let seconds = 5; seconds <= 3600; seconds++) {
    const shots = shotLengths(seconds)
    expect(shots.reduce((a, b) => a + b, 0)).toBe(seconds)
    expect(shots.every(n => n >= 5 && n <= 15)).toBe(true)
  }
})

it('does not feed the finale to the opening shot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-shot-test-'))
  try {
    const prompts: string[] = []
    const result = await produce({ root, python: 'unused' }, {
      workspace: root, imagePrompt: 'City rooftop',
      videoPrompt: 'Toma 1: corre. Toma 2: Corte final.',
      scenes: ['Corre entre charcos con lluvia', 'Salta sobre el dron'], dialogue: ['Siente el viento', 'Corte final'], durationSeconds: 25,
    }, new AbortController().signal, async () => Buffer.from('reference'),
    async (_image, prompt) => {
      prompts.push(prompt)
      return Buffer.from('fixture video')
    })
    expect(result).toEqual({ completed: 1, total: 2 })
    expect(prompts[0]).toContain('Corre entre charcos con lluvia')
    expect(prompts[0]).not.toMatch(/Corte final|Salta sobre el dron/)
    expect(prompts[0]).toContain('Spoken dialogue (say exactly once): "Siente el viento"')
    const [job] = await readdir(root)
    const files = await readdir(join(root, job!))
    expect(files.sort()).toEqual(['0.mp4', 'cast.png', 'script.json', 'visual-plan-v1.json'])
    const saved = JSON.parse(await readFile(join(root, job!, 'script.json'), 'utf8')) as { clips: unknown[] }
    expect(saved.clips).toEqual([
      { path: join(root, job!, '0.mp4'), keepFrames: 360 }, { path: join(root, job!, '1.mp4'), keepFrames: 240 },
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects repeated scene text before drawing or rendering', async () => {
  const fail = async () => { throw new Error('Unexpected renderer call') }
  await expect(produce({ root: 'unused', python: 'unused' }, {
    workspace: 'unused', imagePrompt: 'City rooftop', videoPrompt: 'Multi-shot',
    scenes: ['Run across the rooftop', ' run across the rooftop '], durationSeconds: 25,
  }, new AbortController().signal, fail, fail)).rejects.toThrow('acción distinta')
})

it('passes literal native speech in a tagged track, not as camera directions or on-screen text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-native-dialogue-'))
  try {
    const prompts: string[] = []
    await produce({ root, python: 'unused' }, {
      workspace: root, imagePrompt: 'Toy in a blue outfit', videoPrompt: 'Intro',
      scenes: ['Ken waves and then lowers his hand. Static medium shot.', 'Ken lifts the red box.'],
      dialogue: ['Hola, bienvenidos al show de Ken.', 'Miren lo que encontré.'],
      nativeAudio: { language: 'Spanish', voice: 'an adult Dominican voice', speakerAppearance: 'adult-man', soundscape: 'Quiet room tone.', music: 'N/A' },
      durationSeconds: 16,
    }, AbortSignal.timeout(5000), async () => Buffer.from('reference'),
    async (_image, prompt) => {
      prompts.push(prompt)
      return Buffer.from('fixture video')
    })
    const [opening] = prompts
    expect(opening).toContain('detailed_description:')
    expect(opening).toContain('The speaking character is an adult man.')
    expect(opening).toMatch(/\[\d+s-\d+s\].*<d>/u)
    expect(opening).toContain('closed-mouth reaction')
    expect(opening).toContain('Ken waves and then lowers his hand.')
    expect(opening).toContain('(S1)')
    expect(opening?.match(/<d>.*?<\/d>/gu)).toEqual(['<d>[Spanish] Hola, bienvenidos al show de Ken.</d>'])
    expect(opening).not.toContain('faces camera')
    expect(opening).toContain('established eyeline')
    expect(opening).toContain('overall_soundscape:\nQuiet room tone.')
    expect(opening).toContain('non_diegetic_music:\nN/A')
    expect(opening).not.toContain('Miren lo que encontré.')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects dialogue markup smuggled into the shot directions before the GPU starts', async () => {
  const fail = async () => { throw new Error('Unexpected renderer call') }
  await expect(produce({ root: 'unused', python: 'unused' }, {
    workspace: 'unused', imagePrompt: 'Toy', videoPrompt: 'Intro',
    scenes: ['Ken waves <d>Unintended line</d>'], dialogue: ['Hola.'],
    nativeAudio: { language: 'Spanish', voice: 'an adult Dominican voice', speakerAppearance: 'adult-man', soundscape: 'Quiet room tone.', music: 'N/A' },
    durationSeconds: 5,
  }, AbortSignal.timeout(5000), fail, fail)).rejects.toThrow(/diálogo.*marcas/i)
})

it('retries only the rejected spoken shot with a different seed before committing it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-verified-speech-'))
  try {
    const seeds: Array<number | undefined> = []
    const verified: string[] = []
    const result = await produce({ root, python: 'unused' }, {
      workspace: root, imagePrompt: 'Toy', videoPrompt: 'Intro',
      scenes: ['Mediapuerca waves at the camera.', 'Ken reacts.'],
      dialogue: ['Esto se los debe Mediapuerca.', ''],
      nativeAudio: { language: 'Spanish', voice: 'Dominican Spanish', soundscape: 'Quiet stage.', music: 'N/A' },
      durationSeconds: 16,
    }, AbortSignal.timeout(5000), async () => Buffer.from('reference'),
    async (_image, _prompt, _seconds, _previous, _refs, seed?: number) => {
      seeds.push(seed)
      return Buffer.from(seeds.length === 1 ? 'garbled' : 'clear')
    }, async (clip: Buffer) => {
      verified.push(clip.toString())
      return clip.toString() === 'clear'
    })
    expect(result).toEqual({ completed: 1, total: 2 })
    expect(seeds).toEqual([42, 43])
    expect(verified).toEqual(['garbled', 'clear'])
    const [job] = await readdir(root)
    expect(await readFile(join(root, job!, '0.mp4'), 'utf8')).toBe('clear')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps a single worker warm on retry and releases it on acceptance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-verified-speech-'))
  try {
    const seeds: Array<number | undefined> = []
    const verified: string[] = []
    const result = await produce({ root, python: 'unused' }, {
      workspace: root, imagePrompt: 'Toy', videoPrompt: 'Intro',
      scenes: ['Mediapuerca waves at the camera.', 'Ken reacts.'],
      dialogue: ['Esto se los debe Mediapuerca.', ''],
      nativeAudio: { language: 'Spanish', voice: 'Dominican Spanish', soundscape: 'Quiet stage.', music: 'N/A' },
      durationSeconds: 16,
    }, AbortSignal.timeout(5000), async () => Buffer.from('reference'),
    async function* (_image, _prompt, _seconds, _previous, _refs, seed?: number) {
      seeds.push(seed)
      try { yield Buffer.from('garbled'); yield Buffer.from('clear') } finally { seeds.push(0) }
    }, async (clip: Buffer) => {
      verified.push(clip.toString())
      return clip.toString() === 'clear'
    })
    expect(result).toEqual({ completed: 1, total: 2 })
    expect(seeds).toEqual([42, 0])
    expect(verified).toEqual(['garbled', 'clear'])
    const [job] = await readdir(root)
    expect(await readFile(join(root, job!, '0.mp4'), 'utf8')).toBe('clear')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('never commits dialogue that still fails after the only retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-rejected-speech-'))
  try {
    let renders = 0
    await expect(produce({ root, python: 'unused' }, {
      workspace: root, imagePrompt: 'Toy', videoPrompt: 'Intro',
      scenes: ['The orange toy waves.', 'Ken reacts.'], dialogue: ['Esto se los debe Mediapuerca.', ''],
      nativeAudio: { language: 'Spanish', voice: 'Dominican Spanish', soundscape: 'Quiet stage.', music: 'N/A' },
      durationSeconds: 16,
    }, AbortSignal.timeout(5000), async () => Buffer.from('reference'),
    async () => { renders++; return Buffer.from('invalid speech') }, async () => false)).rejects.toThrow(/no se pudo verificar/i)
    expect(renders).toBe(2)
    const [job] = await readdir(root)
    expect(await readdir(join(root, job!))).not.toContain('0.mp4')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('anchors a single native utterance at the actor cue without losing the ambience or score', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-speaker-'))
  try {
    await produce({ root, python: 'unused' }, {
      workspace: root, imagePrompt: 'Stage', videoPrompt: 'Scene',
      scenes: ['Ken waves. [speaker: Ana] Ken smiles.', 'The curtain falls.'], dialogue: ['Hola...', ''],
      nativeAudio: { language: 'Spanish', voice: 'a warm alto', soundscape: 'Curtain rustle.', music: 'Guitar.' },
      durationSeconds: 16,
    }, AbortSignal.timeout(5000), async () => Buffer.from('cast'), async (_image, prompt) => {
      expect(prompt).toMatch(/Ken waves.*Ana .*<d>\[Spanish\] Hola\.<\/d>[\s\S]*Ken smiles/u)
      expect(prompt.match(/<d>/gu)).toHaveLength(1)
      expect(prompt).toContain('Curtain rustle.')
      expect(prompt).toContain('Guitar.')
      return Buffer.from('shot')
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects invented speech in nonverbal shots and avoids retrying rejected seeds after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-ambient-'))
  try {
    const seeds: number[] = []
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(produce({ root, python: 'unused' }, {
        workspace: root, imagePrompt: 'Stage', videoPrompt: 'Scene',
        scenes: ['Rain falls.', 'Lights dim.'], dialogue: ['', ''], durationSeconds: 16,
        nativeAudio: { language: 'Spanish', voice: 'N/A', soundscape: 'Rain.', music: 'Guitar.' },
      }, AbortSignal.timeout(5000), async () => Buffer.from('cast'), async (_image, _prompt, _seconds, _prev, _refs, seed) => {
        seeds.push(seed!)
        return Buffer.from('unwanted speech')
      }, async (_video, expected) => {
        expect(expected).toBe('')
        return false
      })).rejects.toThrow(/verificar/u)
    }
    expect(seeds).toEqual([42, 43, 44, 45])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


it('recovers a disputed take without waiting for approval and checkpoints the replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-name-review-'))
  const plan = {
    workspace: root, imagePrompt: 'Stage', videoPrompt: 'Ken on stage', durationSeconds: 16,
    scenes: ['Ken waves. [speaker: Ken] Ken smiles.', 'Curtains fall.'],
    dialogue: ['Bienvenidos al show de Ken.', ''],
    nativeAudio: { language: 'Spanish', voice: 'Adult Dominican voice', soundscape: 'Quiet stage', music: 'N/A' },
  }
  const seeds: number[] = []
  try {
    const result = await produce({ root, python: 'unused' }, plan, AbortSignal.timeout(5000),
      async () => Buffer.from('cast'), async (_i, _p, _s, _prev, _refs, seed) => {
        seeds.push(seed!)
        return Buffer.from(String(seed))
      }, async video => video.toString() === '42' ? 'review' : true)
    expect(result).toMatchObject({ completed: 1, total: 2 })
    expect(seeds).toEqual([42, 43])
    const [folder] = await readdir(root)
    expect(await readFile(join(root, folder!, '0.mp4'), 'utf8')).toBe('43')
    expect(await readFile(join(root, folder!, '0.review.mp4'), 'utf8')).toBe('42')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['buffer', 'stream'] as const)('resumes %s after an interruption without redrawing or repeating its retry', async (mode) => {
  const root = await mkdtemp(join(tmpdir(), 'h3-review-resume-'))
  const plan = {
    workspace: root, imagePrompt: 'Stage', videoPrompt: 'Scene', durationSeconds: 16,
    scenes: ['Ken waves.', 'Lights dim.'], dialogue: ['Hola.', ''],
    nativeAudio: { language: 'Spanish', voice: 'Adult voice', soundscape: 'Quiet', music: 'N/A' },
  }
  const stop = new AbortController()
  let renders = 0
  const draw = async () => Buffer.from('cast')
  const review = async () => 'review' as const
  try {
    const next = async () => {
      if (++renders === 2) { stop.abort(new Error('interrupted')); throw stop.signal.reason }
      return Buffer.from('kept')
    }
    async function* stream() { yield await next(); yield await next() }
    await expect(produce({ root, python: 'unused' }, plan, stop.signal, draw,
      mode === 'stream' ? stream : next, review)).rejects.toThrow('interrupted')
    const result = await produce({ root, python: 'unused' }, plan, AbortSignal.timeout(5000),
      async () => { throw Error('redrew cast') }, async () => { throw Error('rerendered the spent retry') }, review)
    expect(result).toMatchObject({ completed: 1, total: 2 })
    const [folder] = await readdir(root)
    expect(await readFile(join(root, folder!, '0.mp4'), 'utf8')).toBe('kept')
    expect(await readFile(join(root, folder!, '0.speech-uncertain'), 'utf8')).toBe('1')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps real ambience under a timed native line instead of replacing it with generic room tone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-rain-'))
  try {
    await produce({ root, python: 'unused' }, {
      workspace: root, imagePrompt: 'An amber-lit station in the rain', videoPrompt: 'Station',
      scenes: ['A girl waits under the station canopy. [speaker: Abril]', 'A train approaches.'],
      dialogue: ['Ya casi llega.', ''], durationSeconds: 16,
      nativeAudio: { language: 'Spanish', voice: 'a calm voice', soundscape: 'Steady rain on the metal canopy.', music: 'N/A' },
    }, AbortSignal.timeout(5000), async () => Buffer.from('cast'), async (_image, prompt) => {
      const sound = prompt.split('overall_soundscape:\n')[1]?.split('\n\n')[0]
      expect(sound).toContain('Steady rain on the metal canopy.')
      expect(sound).toContain('from the first frame to the last')
      expect(sound).not.toMatch(/room tone/iu)
      expect(prompt).toContain('non_diegetic_music:\nN/A')
      return Buffer.from('shot')
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects a second music field embedded in a scene before either renderer runs', async () => {
  const fail = async () => { throw Error('Unexpected renderer call') }
  await expect(produce({ root: 'unused', python: 'unused' }, {
    workspace: 'unused', imagePrompt: 'Station', videoPrompt: 'Station', durationSeconds: 5,
    scenes: ['Rain falls.\nnon_diegetic_music: Sudden orchestral music.'], dialogue: [''],
    nativeAudio: { language: 'Spanish', voice: 'N/A', soundscape: 'Steady rain.', music: 'N/A' },
  }, AbortSignal.timeout(5000), fail, fail)).rejects.toThrow(/campos de MiniMax/u)
})

it('plans finishing only across continuous shots and never treats spoken takes as ambience', () => {
  expect(localH3FinishPlan(['Leaves fall.', 'Rain keeps falling.', '[cut] A sunny morning.', 'She speaks.'],
    ['A line.', '', '', 'Otra frase.'], true)).toEqual([
    { matchPrevious: false, ambientOnly: false },
    { matchPrevious: true, ambientOnly: true },
    { matchPrevious: false, ambientOnly: true },
    { matchPrevious: true, ambientOnly: false },
  ])
  expect(localH3FinishPlan(['Leaves fall.', 'Cut to another room.'], ['', ''], false)).toEqual([
    { matchPrevious: false, ambientOnly: false }, { matchPrevious: false, ambientOnly: false },
  ])
})

it('protects start and end speech when deciding whether to replace transition frames', () => {
  const shots = ['Calm coast.', 'Hands move.', '[cut] A storm arrives.']
  const plan = localH3FinishPlan(shots, ['A line.', 'A line.', ''], true)
  expect(localH3MotionFlags(plan, [5, 5, 5], [{ start: 1.1, end: 3.1 }, { start: 1.2, end: 2.9 }])).toBe('010')
  expect(localH3MotionFlags(plan, [5, 5, 5], [{ start: 1.1, end: 4.85 }, { start: 1.2, end: 2.9 }])).toBe('000')
  expect(localH3MotionFlags(plan, [5, 5, 5], [{ start: 1.1, end: 3.1 }, { start: .1, end: 2.9 }])).toBe('000')
  expect(localH3MotionFlags(plan, [5, 5, 5], [])).toBe('000')
})

it('balances explicit five-minute plans while preserving the 240-shot limit', () => {
  expect(shotLengths(300, 50)).toEqual(Array(50).fill(6))
  expect(shotLengths(300, 40)).toEqual([...Array(20).fill(8), ...Array(20).fill(7)])
  expect(shotLengths(25, 2)).toEqual([15, 10])
  expect(() => shotLengths(300, 61)).toThrow(/toma/)
  expect(() => shotLengths(3600, 241)).toThrow(/toma/)
})

it('uses one scene bed only for supported ambience and verified dialogue timings', () => {
  const rain = { language: 'Spanish', voice: 'Male reader', soundscape: 'Gentle rain on the bridge', music: 'N/A' }
  const speech = { start: 1, end: 3 }
  expect(localH3ContinuousBed(rain, ['Hola', ''], [speech, undefined])).toBe('rain')
  expect(localH3ContinuousBed(rain, ['Hola'], [undefined])).toBeUndefined()
  expect(localH3ContinuousBed({ ...rain, music: 'String quartet' }, ['Hola'], [speech])).toBeUndefined()
  expect(localH3ContinuousBed({ ...rain, soundscape: 'Rain and a loud door slam' }, ['Hola'], [speech])).toBeUndefined()
})


it('checkpoints repaired silent audio after two rejected candidates and keeps the source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-silent-repair-'))
  let attempts = 0
  let repairs = 0
  try {
    const result = await produce({
      root, python: 'unused',
      repairSilentAudio: async (source, target, _seconds, ambience) => {
        expect(await readFile(source, 'utf8')).toBe('invented speech 1')
        expect(ambience).toBe('wind')
        repairs++
        await writeFile(target, 'same video with wind')
      },
    }, {
      workspace: root, imagePrompt: 'Stage', videoPrompt: 'Scene',
      scenes: ['The boy appears.', '[cut] The hall darkens.'], dialogue: ['', ''], durationSeconds: 16,
      nativeAudio: { language: 'Spanish', voice: 'N/A', soundscape: 'Wind and footsteps.', music: 'Strings.', speakerAppearance: 'adult-man' },
    }, AbortSignal.timeout(5000), async () => Buffer.from('cast'),
    async (_image, prompt) => {
      expect(prompt).not.toMatch(/speaking character|speaks once|<d>/iu)
      expect(prompt).toContain('Wind and footsteps.')
      expect(prompt).toContain('Strings.')
      expect(prompt).toContain('strictly instrumental')
      return Buffer.from('invented speech ' + ++attempts)
    },
    async (video, expected) => expected === '' && video.toString() === 'same video with wind')
    expect(result).toEqual({ completed: 1, total: 2 })
    expect([attempts, repairs]).toEqual([2, 1])
    const [folder] = await readdir(root)
    expect(await readFile(join(root, folder!, '0.mp4'), 'utf8')).toBe('same video with wind')
    expect(await readFile(join(root, folder!, '0.rejected-voice.mp4'), 'utf8')).toBe('invented speech 1')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps the selected cast voice and refuses to promote uncertain speech to a series final', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-series-voices-'))
  const voices = [
    { speaker: 'Abril', voice: 'clear Dominican Spanish female voice' },
    { speaker: 'Mentor', voice: 'raspy elderly Spanish male voice' },
  ]
  const plan = {
    workspace: root, imagePrompt: 'Stage', videoPrompt: 'Scene', durationSeconds: 16,
    scenes: ['Two characters look at the sky. [speaker: Abril]', 'Clouds part.'],
    dialogue: ['Mira el cielo.', ''], speakerVoices: voices, speechQuality: 'verified-series' as const,
    nativeAudio: { language: 'Spanish', voice: 'global female, mentor male, boy, villain', soundscape: 'Quiet', music: 'N/A' },
  }
  const prompts: string[] = []
  const render = async (_image: Buffer, prompt: string) => {
    prompts.push(prompt)
    return Buffer.from('take')
  }
  const review = async () => 'review' as const
  try {
    await expect(produce({ root, python: 'unused' }, plan, AbortSignal.timeout(5000),
      async () => Buffer.from('cast'), render, review)).rejects.toThrow('No se pudo verificar')
    expect(prompts).toHaveLength(2)
    for (const prompt of prompts) {
      expect(prompt).toContain(voices[0]!.voice)
      expect(prompt).not.toContain(voices[1]!.voice)
      expect(prompt).not.toContain(plan.nativeAudio.voice)
    }
    const folder = join(root, (await readdir(root))[0]!)
    expect(await readdir(folder)).toContain('0.review.mp4')
    expect(await readdir(folder)).not.toContain('0.mp4')
    await expect(produce({ root, python: 'unused' }, plan, AbortSignal.timeout(5000),
      async () => Buffer.from('cast'), render, review)).rejects.toThrow('No se pudo verificar')
    expect(prompts).toHaveLength(2)
    expect(resolveH3SpeakerVoice(voices, ' MENTOR ', true)).toStrictEqual(voices[1])
    expect(() => resolveH3SpeakerVoice(voices, 'Invitado', true)).toThrow('ficha de voz')
    expect(() => resolveH3SpeakerVoice([...voices, voices[0]!], 'Abril', true)).toThrow('duplicada')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('locks the production visual style through spoken and silent intentional cuts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-style-lock-'))
  const prompts: string[] = []
  const plan = {
    workspace: root, imagePrompt: 'Elena with a green coat', videoPrompt: 'A mystery',
    visualStyle: '2D hand-drawn anime, ink outlines, flat cel colors, never live action',
    scenes: ['Elena points sideways. [speaker: Elena]', '[cut] A clock on the wall.', '[cut] The empty street.'],
    dialogue: ['Mira.', '', ''], durationSeconds: 18,
    nativeAudio: { language: 'Spanish', voice: 'young female voice', soundscape: 'wind', music: 'N/A' },
  }
  const render = async (_image: Buffer, prompt: string) => {
    prompts.push(prompt)
    return Buffer.from('fixture video')
  }
  try {
    for (let i = 0; i < 2; i++) await produce({ root, python: 'unused' }, plan,
      AbortSignal.timeout(5000), async () => Buffer.from('reference'), render, async () => true)
    expect(prompts).toHaveLength(2)
    for (const prompt of prompts) expect(prompt).toContain(plan.visualStyle)
    expect(prompts[0]).not.toContain('A clock on the wall')
    expect(prompts[1]).not.toContain('Elena points sideways')
    expect(prompts[1]).not.toContain('young female voice')
  } finally { await rm(root, { recursive: true, force: true }) }
})
