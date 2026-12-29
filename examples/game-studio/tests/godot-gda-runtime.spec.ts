import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveGameProject, buildGdaOperation, assertGdaResult, archiveGameCheckpoint, prepareNativeQaFrameBudget } from '../godot/gda-runtime.mjs'

const roots: string[] = []
function project() {
  const workspace = mkdtempSync(join(tmpdir(), 'phoenix-gda-'))
  roots.push(workspace)
  const game = join(workspace, 'game')
  mkdirSync(game)
  writeFileSync(join(game, 'project.godot'), '[application]')
  return { workspace, game }
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
describe('native GDA operations', () => {
  it('resolves only a real Godot project in the given workspace', () => {
    const { workspace, game } = project()
    expect(resolveGameProject(workspace, 'game')).toBe(game)
    expect(() => resolveGameProject(workspace, '..')).toThrow()
    expect(() => resolveGameProject(workspace, '.')).toThrow('project.godot')
  })
  it('maps only typed operations, never arbitrary commands or output paths', () => {
    expect(buildGdaOperation('validate', {})).toEqual(['script', 'validate', '--all'])
    expect(buildGdaOperation('start', {})).toEqual(['daemon', 'start', '--windowed'])
    expect(buildGdaOperation('input', { action: 'ui_right', frames: 20 })).toEqual(['input', 'tap', '--action', 'ui_right', '--hold-frames', '20'])
    expect(buildGdaOperation('input', { action: 'jump', frames: 2, route: 'event' })).toEqual(
      ['input', 'tap', '--action', 'jump', '--hold-frames', '2', '--as-event'])
    expect(buildGdaOperation('input', { key: 'Space', frames: 2 })).toEqual(['input', 'tap', '--key', 'Space', '--hold-frames', '2'])
    expect(() => buildGdaOperation('input', { action: 'jump', key: 'Space', frames: 2 })).toThrow()
    expect(() => buildGdaOperation('input', { key: '--project', frames: 2 })).toThrow()
    expect(() => buildGdaOperation('input', { action: 'jump', frames: 2, route: 'invalid' as never })).toThrow()
    expect(() => buildGdaOperation('input', { action: '--project', frames: 2 })).toThrow()
    expect(() => buildGdaOperation('input', { action: 'ui_right', frames: 10000 })).toThrow()
    expect(() => buildGdaOperation('arbitrary', {})).toThrow()
  })
  it('does not treat structured validation failures or failed launches as success', () => {
    expect(() => assertGdaResult('validate', { valid: false, scripts: [] })).toThrow('validation')
    expect(() => assertGdaResult('ready', { launched: true, clean_start: false })).toThrow('startup')
    expect(() => assertGdaResult('tree', { error: { code: 'live_failed' } })).toThrow('live_failed')
    expect(assertGdaResult('validate', { valid: true, scripts: [] })).toMatchObject({ valid: true })
  })
})

it('archives real hash-matched viewport evidence without overwriting other milestones', () => {
  const { game } = project()
  const folder = join(game, '.phoenix-game-runtime')
  mkdirSync(folder)
  const frame = join(folder, 'latest.png')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2HcAAAAASUVORK5CYII=', 'base64')
  writeFileSync(frame, png)
  const sha256 = createHash('sha256').update(png).digest('hex')
  const state = { schemaVersion: 1, engine: 'godot', status: 'running', capturedAt: Date.now(),
    width: 1, height: 1, bytes: png.length, sha256, sessionId: 'test-native', renderFrame: 7, scene: 'res://main.tscn', frame }
  const intro = archiveGameCheckpoint(game, 'intro', state)
  const ground = archiveGameCheckpoint(game, 'ground-left', state)
  expect(intro.frame).not.toBe(ground.frame)
  expect(readFileSync(intro.frame)).toEqual(png)
  expect(JSON.parse(readFileSync(intro.receipt, 'utf8'))).toMatchObject({ label: 'intro', sha256, scene: state.scene, renderFrame: 7 })
  expect(() => archiveGameCheckpoint(game, '../outside', state)).toThrow('label')
  expect(() => archiveGameCheckpoint(game, 'wrong', { ...state, sha256: 'bad' })).toThrow('match')
})

it('caps an uncapped native QA launch without replacing an existing project or override', () => {
  const { game } = project()
  const path = join(game, 'override.cfg')
  const original = readFileSync(join(game, 'project.godot'), 'utf8')
  const budget = prepareNativeQaFrameBudget(game)
  expect(budget.maxFps).toBe(60)
  expect(readFileSync(path, 'utf8')).toContain('run/max_fps=60')
  budget.release()
  expect(existsSync(path)).toBe(false)
  expect(readFileSync(join(game, 'project.godot'), 'utf8')).toBe(original)
  const changed = prepareNativeQaFrameBudget(game)
  writeFileSync(path, '[application]\nrun/max_fps=90\n')
  changed.release()
  expect(readFileSync(path, 'utf8')).toBe('[application]\nrun/max_fps=90\n')
  writeFileSync(path, '[application]\nrun/max_fps=120\n')
  const existing = prepareNativeQaFrameBudget(game)
  existing.release()
  expect(readFileSync(path, 'utf8')).toBe('[application]\nrun/max_fps=120\n')
  rmSync(path)
  writeFileSync(join(game, 'project.godot'), '[application]\nrun/max_fps=30\n')
  const authored = prepareNativeQaFrameBudget(game)
  expect(authored.maxFps).toBe(30)
  expect(existsSync(path)).toBe(false)
  authored.release()
})

it('captures a native input before and immediately after dispatch without asserting game completion', async () => {
  const { game } = project()
  const folder = join(game, '.phoenix-game-runtime')
  mkdirSync(folder)
  const frame = join(folder, 'latest.png')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2HcAAAAASUVORK5CYII=', 'base64')
  const sha256 = createHash('sha256').update(png).digest('hex')
  const order: string[] = []
  let renderFrame = 7
  const capture = async () => {
    order.push('capture')
    writeFileSync(frame, png)
    return { schemaVersion: 1, engine: 'godot', status: 'running', capturedAt: Date.now(),
      width: 1, height: 1, bytes: png.length, sha256, sessionId: 'test-native', renderFrame: renderFrame++, scene: 'res://main.tscn', frame }
  }
  const dispatch = async (args: string[]) => {
    order.push('dispatch')
    expect(args).toEqual(['input','tap','--action','jump','--hold-frames','2','--as-event'])
    return { kind: 'tap', action: 'jump' }
  }
  const { runNativeInputProbe } = await import('../godot/gda-runtime.mjs')
  const result = await runNativeInputProbe(game, { label: 'start', action: 'jump', route: 'event', frames: 2 }, capture, dispatch)
  expect(order).toEqual(['capture', 'dispatch', 'capture'])
  expect(result.before.label).toBe('start-before')
  expect(result.after.label).toBe('start-after')
  expect(result.after.renderFrame).toBeGreaterThan(result.before.renderFrame)
  expect(result.changed).toBe(false)
  expect(result.playabilityCertified).toBe(false)
  expect(readFileSync(result.before.frame)).toEqual(png)
  expect(readFileSync(result.after.frame)).toEqual(png)
  await expect(runNativeInputProbe(game, { label: '../bad', action: 'jump', frames: 2 }, capture, dispatch)).rejects.toThrow('label')
  expect(order).toEqual(['capture', 'dispatch', 'capture'])
})


describe('bounded deterministic game input sequences', () => {
  it('combines movement and jumping on one physics clock with balanced releases', () => {
    const args = buildGdaOperation('input', { actions: [
      { action: 'move_right', start: 0, frames: 100 },
      { action: 'jump', start: 35, frames: 2 },
      { action: 'pause', start: 105, frames: 2, route: 'event' },
    ] })
    expect(args.slice(0, 3)).toEqual(['input', 'sequence', '--events'])
    expect(JSON.parse(args[3]!)).toEqual([
      { type: 'action', action: 'move_right', physics_frame: 0 },
      { type: 'action', action: 'jump', physics_frame: 35 },
      { type: 'action', action: 'jump', physics_frame: 37, release: true },
      { type: 'action', action: 'move_right', physics_frame: 100, release: true },
      { type: 'action', action: 'pause', physics_frame: 105, as_event: true },
      { type: 'action', action: 'pause', physics_frame: 107, release: true, as_event: true },
    ])
  })
  it('rejects conflicting, unbounded or unknown options before dispatch', () => {
    const valid = { action: 'jump', start: 0, frames: 2 }
    expect(() => buildGdaOperation('input', { actions: [] })).toThrow()
    expect(() => buildGdaOperation('input', { actions: [valid], action: 'move_right', frames: 2 })).toThrow()
    expect(() => buildGdaOperation('input', { actions: [{ ...valid, action: '--project' }] })).toThrow()
    expect(() => buildGdaOperation('input', { actions: [{ ...valid, start: 598 }] })).toThrow()
    expect(() => buildGdaOperation('input', { actions: [valid, { ...valid, start: 1 }] })).toThrow()
    expect(() => buildGdaOperation('input', { actions: [{ ...valid, route: 'anything' as never }] })).toThrow()
    expect(() => buildGdaOperation('input', { actions: [{ ...valid, teleport: true } as never] })).toThrow()
    expect(() => buildGdaOperation('input', { actions: Array.from({ length: 25 }, (_, i) => ({ ...valid, start: i * 3 })) })).toThrow()
  })
})

it('sends structured input through stdin rather than the Windows executable argument parser', async () => {
  const { prepareGdaInputTransport } = await import('../godot/gda-runtime.mjs')
  const args = buildGdaOperation('input', { actions: [{ action: 'jump', start: 0, frames: 2 }] })
  const transport = prepareGdaInputTransport(args)
  expect(transport.args).toEqual(['input', 'sequence', '--params-json', '-'])
  expect(JSON.parse(transport.stdin!)).toEqual({ events: JSON.parse(args[3]!) })
  expect(prepareGdaInputTransport(['input', 'tap', '--action', 'jump'])).toEqual({
    args: ['input', 'tap', '--action', 'jump'], stdin: null,
  })
})
