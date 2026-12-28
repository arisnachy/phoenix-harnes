import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveGameProject, buildGdaOperation, assertGdaResult } from '../godot/gda-runtime.mjs'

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
