import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planGameAssets } from '../plan-game-assets.mjs'
import { reviewGameProduction } from '../game-production-qa.mjs'

describe('Game Studio whole-scene art plan', () => {
  it('requires all action game deliverables, not only protagonist portraits', () => {
    const shooter = JSON.parse(readFileSync(resolve(process.cwd(), 'examples/game-studio/jungle-echo.manifest.json'), 'utf8')) as Record<string, unknown>
    const plan = planGameAssets(shooter)
    const families = new Set(plan.tasks.map((task: { family: string }) => task.family))
    for (const family of ['hero', 'enemies', 'bosses', 'boss-attacks', 'abilities', 'backgrounds', 'weapons', 'projectiles', 'powers', 'props', 'effects', 'audio']) {
      expect(families.has(family)).toBe(true)
    }
    expect(plan.stage).toMatch(/NOT BUILT/u)
    expect(plan.tasks.every((task: { status: string }) => task.status === 'pending')).toBe(true)
    const enemyTasks = plan.tasks.filter((task: { family: string }) => task.family === 'enemies')
    expect(enemyTasks.length).toBeGreaterThan(0)
    const bossAttacks = plan.tasks.filter((task: { family: string }) => task.family === 'boss-attacks')
    expect(bossAttacks.length).toBeGreaterThanOrEqual(2)
    expect(bossAttacks.every(task => task.animations.includes('impact-sfx'))).toBe(true)
    expect(plan.tasks.some((task: { family: string; id: string }) => task.family === 'abilities'
      && task.id === 'arcane-pulse')).toBe(true)
  })

  it('does not invent characters or bosses in a logic puzzle', () => {
    const manifest = JSON.parse(readFileSync(resolve(process.cwd(), 'examples/game-studio/lumen-circuit.manifest.json'), 'utf8')) as Record<string, unknown>
    const plan = planGameAssets(manifest)
    expect(plan.tasks.some((task: { family: string }) => task.family === 'hero' || task.family === 'bosses')).toBe(false)
    expect(plan.tasks.some((task: { family: string }) => task.family === 'backgrounds')).toBe(true)
  })

  it('reuses mapped existing assets but keeps unbound art and gameplay tasks pending', () => {
    const source = JSON.parse(readFileSync(resolve(process.cwd(), 'examples/game-studio/jungle-echo.manifest.json'), 'utf8'))
    const game = { ...source, art: { hero: { imageId: 'hero-png' },
      backgrounds: [{ id: 'sky', imageId: 'sky-png' }] } }
    const result = planGameAssets(game, {
      images: ['hero-png', 'sky-png', 'orphan-png'], audio: ['phoenix-audio-shoot'],
    })
    expect(result.tasks.find(task => task.family === 'hero')?.status).toBe('reusable-needs-integration')
    expect(result.tasks.find(task => task.family === 'backgrounds' && task.id === 'sky')?.status).toBe('reusable-needs-integration')
    expect(result.tasks.find(task => task.family === 'audio' && task.id === 'shoot')?.status).toBe('reusable-needs-integration')
    expect(result.tasks.find(task => task.family === 'enemies')?.status).toBe('pending')
    expect(result.existingAssets.unbound).toContain('orphan-png')
    expect(result.stage).toMatch(/NOT BUILT/u)
  })

  it('reports a shooter roster lacking enemy/boss/layer designs before image-generation calls', () => {
    const plan = planGameAssets({ title: 'Empty', genre: 'run-and-gun', level: {}, audio: { cues: [] } })
    expect(plan.missingDesignDecisions).toEqual(expect.arrayContaining([
      'define enemy types and behaviors', 'define boss and distinct phases',
      'design at least 3 independently illustrated parallax layers',
    ]))
  })
})


describe('Native console-grade game asset planning', () => {
  it('plans rigged mesh actors, environments, effects and a cinematic intro instead of placeholder PNGs', () => {
    const manifest = {
      title: 'Original adventure', genre: '3D action RPG', production: { engine: 'godot', dimension: 3, intro: true },
      player: { id: 'hero', abilities: [{ id:'dash' }] }, enemies: [{ id:'guardian' }], bosses: [{ id:'overlord' }],
      level: { layers: [{ id:'citadel' }] }, audio: { cues: ['dash','hit'] },
    }
    const plan = planGameAssets(manifest)
    for (const family of ['hero','enemies','bosses']) {
      expect(plan.tasks.find(t=>t.family===family)?.media).toBe('rigged-glb')
    }
    expect(plan.tasks.find(t=>t.family==='backgrounds')?.media).toBe('godot-scene')
    expect(plan.tasks.find(t=>t.family==='abilities')?.media).toBe('godot-vfx')
    expect(plan.tasks.find(t=>t.family==='cinematics'&&t.id==='intro')?.media).toBe('godot-cinematic')
    expect(plan.tasks.some(t=>t.family==='materials'&&t.id==='hero')).toBe(true)
    expect(plan.tasks.some(t=>t.family==='animations'&&t.id==='guardian')).toBe(true)
    expect(plan.tasks.some(t=>t.family==='ui'&&t.id==='main-menu')).toBe(true)
    expect(plan.tasks.every(t=>t.status==='pending')).toBe(true)
  })
})

describe('Production profiles and complete world planning', () => {
  const platformer = {
    title: 'Celestial Trail', genre: 'plataformas NES', production: { engine: 'godot', dimension: 2, quality: 'production', qualityProfile: 'retro-8bit' },
    player: { id: 'explorer', abilities: [{ id: 'dash' }] }, enemies: [{ id: 'beetle' }],
    levels: [{ id: 'garden', layers: [{ id: 'sky' }, { id: 'hills' }] }, { id: 'cave', layers: [{ id: 'ceiling' }, { id: 'rocks' }] }],
    audio: { cues: ['jump', 'collect'] },
  }
  it('plans original intro, soundtracks, visible playable terrain and every level before publishing', () => {
    const p = planGameAssets(platformer)
    expect(p.qualityProfile.id).toBe('retro-8bit')
    expect(p.tasks.find(t => t.family === 'hero')?.animations).not.toContain('shoot')
    expect(p.tasks.find(t => t.family === 'cinematics' && t.id === 'intro')).toBeTruthy()
    for (const id of ['garden', 'cave']) {
      expect(p.tasks.find(t => t.family === 'terrain' && t.id === id)).toBeTruthy()
      expect(p.tasks.find(t => t.family === 'level-geometry' && t.id === id)).toBeTruthy()
      expect(p.tasks.find(t => t.family === 'soundtrack' && t.id === id)).toBeTruthy()
    }
    expect(p.tasks.filter(t => t.family === 'backgrounds').map(t => t.id)).toEqual(['garden:sky', 'garden:hills', 'cave:ceiling', 'cave:rocks'])
    expect(p.tasks.every(t => t.status === 'pending')).toBe(true)
  })
  it('distinguishes a modern remaster and a cinematic 3D scene while honoring explicit prototype and no-intro requests', () => {
    const modern = planGameAssets({ ...platformer, production: { ...platformer.production, qualityProfile: 'modern-2.5d', intro: false } })
    expect(modern.qualityProfile.id).toBe('modern-2.5d')
    expect(modern.tasks.find(t => t.family === 'cinematics')).toBeUndefined()
    expect(modern.tasks.find(t => t.family === 'terrain')?.media).toBe('godot-scene')
    const aaa = planGameAssets({ ...platformer, genre: '3D open world RPG', production: { engine: 'godot', dimension: 3, qualityProfile: 'cinematic-3d' } })
    expect(aaa.qualityProfile.id).toBe('cinematic-3d')
    expect(aaa.tasks.find(t => t.family === 'hero')?.media).toBe('rigged-glb')
    expect(aaa.tasks.find(t => t.family === 'terrain')?.media).toBe('godot-scene')
    const prototype = planGameAssets({ ...platformer, production: { ...platformer.production, quality: 'prototype' } })
    expect(prototype.tasks.find(t => t.family === 'cinematics')).toBeUndefined()
  })
})

it('compiles production references into native Godot node and asset requirements', () => {
  const p=planGameAssets({ title:'Original trail',genre:'plataformas NES',production:{ engine:'godot',quality:'production',dimension:2 },
    player:{ id:'hero' },enemies:[{ id:'beetle' }],level:{ id:'forest',layers:[{ id:'trees' }] },audio:{ cues:['jump'] } })
  const roles=p.runtimeArchitecture
  expect(roles.find(x=>x.role==='hero')?.nodeOptions).toEqual(expect.arrayContaining([['CharacterBody2D'],['AnimatedSprite2D','AnimationPlayer'],['CollisionShape2D']]))
  expect(roles.find(x=>x.role==='enemy:beetle')?.nodeOptions).toEqual(expect.arrayContaining([['CharacterBody2D','Area2D'],['Area2D','RayCast2D']]))
  expect(roles.find(x=>x.role==='world:forest')?.nodeOptions).toEqual(expect.arrayContaining([['TileMapLayer','StaticBody2D'],['Parallax2D']]))
  expect(roles.find(x=>x.role==='intro')?.assetRequirements.join(' ')).toContain('.ogv')
  expect(p.stage).toMatch(/NOT BUILT/u)
  expect(planGameAssets({ title:'Sudoku',genre:'puzzle' }).runtimeArchitecture).toEqual([])
})
it('distinguishes console generations without modernizing their visual identity', () => {
  const base={ title:'Original game',genre:'plataformas',production:{ engine:'godot',quality:'production' },player:{ id:'hero' } }
  for (const [targetPlatform,id,platform] of [
    ['NES','retro-8bit','NES'],['SNES','retro-16bit','SNES'],['Sega Genesis','retro-16bit','Sega Genesis'],
    ['PlayStation 1','retro-3d','PlayStation 1'],['PlayStation 2','classic-3d','PlayStation 2'],['PlayStation 5','cinematic-3d','PlayStation 5'],
  ] as const) {
    const plan=planGameAssets({ ...base,production:{ ...base.production,targetPlatform } })
    expect(plan.qualityProfile.id,targetPlatform).toBe(id)
    expect(plan.qualityProfile.platform,targetPlatform).toBe(platform)
    if (targetPlatform.startsWith('PlayStation')) expect(plan.runtimeArchitecture[0]?.nodeOptions).toContainEqual(['CharacterBody3D'])
  }
})

it('retains console identity for the requested modern remaster', () => {
  const plan=planGameAssets({ title:'Original game',genre:'plataformas',production:{ engine:'godot',quality:'production',targetPlatform:'SNES',visualStyle:'remaster moderno' },player:{ id:'hero' } })
  expect(plan.qualityProfile).toMatchObject({ id:'modern-2.5d',platform:'SNES' })
  expect(plan.qualityProfile.direction).toContain('preserve the visual identity')
})
it('plans a real versus fighter without inventing a street-brawler campaign', () => {
  const manifest={ title:'Original arena',genre:'versus fighting game',production:{ engine:'godot',quality:'production' },player:{ id:'hero' },enemies:[{ id:'rival' }] }
  const plan=planGameAssets(manifest)
  expect(plan.tasks.find(task=>task.family==='hero')?.animations).toContain('block')
  expect(plan.tasks.find(task=>task.family==='enemies')?.animations).toContain('hitstun')
  expect(plan.tasks.find(task=>task.family==='fight-hud')?.animations).toContain('round-timer')
  expect(plan.missingDesignDecisions.join(' ')).not.toContain('define boss')
  const review=reviewGameProduction(manifest,plan)
  expect(review.missingPlaytests).toContain('round-result')
  expect(review.designIssues.map(issue=>issue.code)).not.toContain('bosses')
})
