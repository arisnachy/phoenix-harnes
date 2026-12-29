import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reviewGameProduction } from '../game-production-qa.mjs'

const plan = { tasks: [{ family: 'hero', id: 'hero' }, { family: 'audio', id: 'music' }] }
const manifest = {
  title: 'Cobalt Run', genre: 'run-and-gun', gameType: 'run-and-gun',
  production: { levelCount: 1, storyDriven: true },
  story: { premise: 'Escape the citadel', ending: 'The crew survives', beats: [{ id: 'escape' }] },
  player: { id: 'pilot', states: ['idle', 'run', 'jump', 'shoot'] },
  controls: { jump: 'Space', shoot: 'J' }, movement: { maximumHorizontalJump: 180 },
  enemies: [{ id: 'drone', behavior: { detection: 'line-of-sight', attack: 'burst', reaction: 'retreat' } }],
  bosses: [{ id: 'warden',
    phases: [{ id: 'guard', startHealthRatio: 1 }, { id: 'enrage', startHealthRatio: .5 }],
    attacks: [
      { id: 'laser', telegraphSeconds: .5, recoverySeconds: .8, counterplay: 'jump' },
      { id: 'blast', telegraphSeconds: .8, recoverySeconds: .4, counterplay: 'dodge' },
    ],
  }],
  levels: [{ id: 'citadel', entry: 'start', exit: 'gate', layers: [{ id: 'sky' }],
    enemyIds: ['drone'], bossId: 'warden', mandatoryJumpGap: 150 }],
  audio: { tracks: [
    { id: 'battle', levelId: 'citadel', source: 'battle.ogg', license: 'original', mood: 'rock' },
    { id: 'warden-theme', bossId: 'warden', source: 'warden.ogg', license: 'original' },
  ] },
}
const evidence = {
  assetBindings: [
    { family: 'hero', id: 'hero', source: 'hero.png', runtimeTarget: 'hero/AnimatedSprite2D', proof: 'capture.png', executed: true },
    { family: 'audio', id: 'music', source: 'battle.ogg', runtimeTarget: 'level/music', proof: 'audio.wav', executed: true },
  ],
  playtests: ['boot','move','jump','collision','combat','boss-patterns','level-completion','visual-review','audio-review']
    .map(id => ({ id, passed: true, runner: 'godot-playtest', artifact: 'qa/' + id + '.json' })),
}
describe('Phoenix Game Studio production QA planning', () => {
  it('tracks every stage but never self-certifies a release from declarations', () => {
    const report = reviewGameProduction(manifest, plan, evidence)
    expect(report.designIssues).toEqual([])
    expect(report.state).toBe('review-candidate-not-certified')
    expect(report.releaseCertified).toBe(false)
    expect(report.phases).toHaveLength(6)
  })
  it('rejects an untested game and unbound presets even when art planning finished', () => {
    const report = reviewGameProduction(manifest, plan)
    expect(report.state).toBe('incomplete')
    expect(report.missingAssetBindings).toEqual(['hero:hero', 'audio:music'])
    expect(report.missingPlaytests).toContain('jump')
  })
  it('detects impossible required jumps and missing enemy and boss behavior', () => {
    const broken = {
      ...manifest,
      enemies: [{ id: 'drone' }],
      bosses: [{ id: 'warden', phases: ['idle', 'enrage'], attacks: [{ id: 'laser' }] }],
      levels: [{ ...manifest.levels[0], mandatoryJumpGap: 250 }],
    }
    const codes = reviewGameProduction(broken, plan, evidence).designIssues.map(x => x.code)
    expect(codes).toContain('enemy-ai')
    expect(codes).toContain('boss-phases')
    expect(codes).toContain('boss-attacks')
    expect(codes).toContain('jump-reachability')
  })
  it('checks each level and track rather than assuming one generic song is enough', () => {
    const missing = {
      ...manifest, production: { levelCount: 2 },
      levels: [...manifest.levels, { ...manifest.levels[0], id: 'finale' }],
    }
    const report = reviewGameProduction(missing, plan, evidence)
    expect(report.designIssues.some(x => x.code === 'level-music' && x.detail.includes('finale'))).toBe(true)
  })
  it('does not impose bosses, weapons and rock music on abstract puzzles', () => {
    const review = reviewGameProduction({ title: 'Logic', genre: 'puzzle',
      level: { id: 'puzzle', entry: 'board', exit: 'win' } }, { tasks: [] })
    expect(review.designIssues.some(x => /boss|enemy|music/u.test(x.code))).toBe(false)
    expect(review.missingPlaytests).toEqual(expect.arrayContaining(['interaction']))
  })
  it('includes the production review in the actual asset-planner JSON CLI output', () => {
    const directory = mkdtempSync(join(tmpdir(), 'phoenix-game-production-'))
    try {
      const input = join(directory, 'manifest.json')
      const output = join(directory, 'production-plan.json')
      writeFileSync(input, JSON.stringify(manifest))
      const result = spawnSync(process.execPath, [
        resolve('examples/game-studio/plan-game-assets.mjs'), input, output,
      ], { encoding: 'utf8', timeout: 15_000 })
      expect(result.status, result.stderr).toBe(0)
      const report = JSON.parse(readFileSync(output, 'utf8'))
      expect(report.productionReview.releaseCertified).toBe(false)
      expect(report.productionReview.missingAssetBindings.length).toBeGreaterThan(0)
      expect(report.productionReview.phases.some((phase: { id: string }) => phase.id === 'gameplay-qa')).toBe(true)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  it('rejects missing production inputs explicitly', () => {
    expect(() => reviewGameProduction({}, null as unknown as { tasks: [] })).toThrow('Actual asset-production plan')
  })
})

it('gives a native platformer concrete repairs for missing visual ground and intro rather than accepting a template', () => {
  const design = { title: 'Original trail', genre: 'plataformas', production: { engine: 'godot', dimension: 2, quality: 'production', qualityProfile: 'retro-8bit' },
    player: { id: 'hero', states: ['idle','run','jump','fall'] }, controls: { jump: 'Space' },
    levels: [{ id: 'garden', entry: 'start', exit: 'goal', layers: [{ id: 'sky' }] }], audio: { tracks: [] } }
  const result = reviewGameProduction(design, { tasks: [] })
  const codes = result.designIssues.map(x => x.code)
  expect(codes).toEqual(expect.arrayContaining(['level-geometry','level-music','intro-design','intro-music']))
  expect(result.missingPlaytests).toEqual(expect.arrayContaining(['ground-readability','entry-exit','intro-playback','intro-transition','music-loop']))
  expect(result.missingPlaytests).not.toContain('combat')
  expect(result.repairQueue.find(x => x.code === 'level-geometry')?.action).toContain('collision')
  expect(result.releaseCertified).toBe(false)
  const silent = reviewGameProduction({ ...design, production: { ...design.production, intro: false },
    audio: { music: false } }, { tasks: [] })
  expect(silent.designIssues.some(x => /intro|music/u.test(x.code))).toBe(false)
  expect(silent.missingPlaytests).not.toContain('music-loop')
})

it('requires an art bible and observed art-direction checks for console-quality native production', () => {
  const base = { title: 'Sky Trails', genre: 'plataformas NES', production: { engine: 'godot', quality: 'production', qualityProfile: 'retro-8bit' },
    player: { id: 'hero', states: ['idle','run','jump'] }, controls: { keyboard:'arrows', touch:'buttons' },
    enemies: [{ id:'beetle' }], levels: [{ id:'forest', entry:'start', exit:'gate', layers:[{ id:'sky' }] }], audio:{ music:false } }
  const incomplete=reviewGameProduction(base,{ tasks:[] })
  expect(incomplete.designIssues.map(x=>x.code)).toContain('art-direction')
  expect(incomplete.missingPlaytests).toEqual(expect.arrayContaining(['style-fidelity','actor-animation','enemy-readability','start-mouse','start-touch','pause-resume','restart']))
  const documented=reviewGameProduction({ ...base,production:{ ...base.production,artDirection:{ palette:['#24445C','#D6C07A','#F2E8C8'],
    characterStyle:'distinct readable silhouettes', worldStyle:'layered forest and outlined traversable surfaces',
    shading:'two-tone pixel shading', animation:'four-frame running cycle with anticipation', ui:'legible 8-bit HUD',
    reference:'original generated concept sheet approved for this game' } } },{ tasks:[] })
  expect(documented.designIssues.some(x=>x.code==='art-direction')).toBe(false)
  expect(documented.releaseCertified).toBe(false)
  const prototype=reviewGameProduction({ ...base,production:{ ...base.production,quality:'prototype' } },{ tasks:[] })
  expect(prototype.designIssues.some(x=>x.code==='art-direction')).toBe(false)
})
