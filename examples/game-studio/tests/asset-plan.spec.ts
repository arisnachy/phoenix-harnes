import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planGameAssets } from '../plan-game-assets.mjs'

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
