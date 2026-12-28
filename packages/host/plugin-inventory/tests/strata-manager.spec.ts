import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { discoverStrata, controlEnv, startStrataOperation, strataJobState } from '../src/local-model/strata-manager.ts'

describe('managed Strata operations', () => {
  it('rejects arbitrary commands before spawning any process', () => {
    expect(() => startStrataOperation('shell' as never)).toThrow('Invalid Strata operation')
    expect(strataJobState().phase).toBe('idle')
  })
})

it('prefers the activated Control, rejects invalid markers and respects an explicit feed', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'phoenix-strata-')))
  try {
    const win = process.platform === 'win32'
    vi.stubEnv(win ? 'LOCALAPPDATA' : 'XDG_DATA_HOME', dir)
    vi.stubEnv('PHOENIX_STRATA_SOURCE', undefined)
    vi.stubEnv('PHOENIX_STRATA_PYTHON', undefined)
    vi.stubEnv('STRATA_UPDATE_FEED', undefined)
    const base = join(dir, win ? 'Strata' : 'strata')
    const parent = join(base, 'components', 'control')
    const active = join(parent, '0.1.82')
    const original = join(base, 'terminal', 'current')
    for (const root of [active, original]) {
      for (const sub of ['tools','serve','python/bin']) mkdirSync(join(root, sub), { recursive:true })
      for (const file of ['setup.py','tools/strata_mcp.py','serve/server.py','strata.py',win ? 'python/python.exe' : 'python/bin/python3']) {
        writeFileSync(join(root, file), '')
      }
    }
    const marker = join(parent, 'active.json')
    writeFileSync(marker, JSON.stringify({ folder:'0.1.82', version:'0.1.82' }))
    expect(discoverStrata().root).toBe(original)
    writeFileSync(join(active, 'BUNDLE.json'), JSON.stringify({ component:'strata-control',version:'0.1.82' }))
    const selected = discoverStrata()
    expect(selected.root).toBe(active)
    expect(controlEnv(selected).STRATA_UPDATE_FEED).toContain('/releases/latest/download/')
    vi.stubEnv('STRATA_UPDATE_FEED', 'custom')
    expect(controlEnv(selected).STRATA_UPDATE_FEED).toBe('custom')
    writeFileSync(marker, JSON.stringify({ folder:'../0.1.82',version:'0.1.82' }))
    expect(discoverStrata().root).toBe(original)
  } finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive:true,force:true })
  }
})

it('recovers the last verified control when an update activates an incomplete bundle', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'phoenix-strata-recovery-')))
  try {
    const win = process.platform === 'win32'
    vi.stubEnv(win ? 'LOCALAPPDATA' : 'XDG_DATA_HOME', dir)
    vi.stubEnv('PHOENIX_STRATA_SOURCE', undefined)
    vi.stubEnv('PHOENIX_STRATA_PYTHON', undefined)
    const base = join(dir, win ? 'Strata' : 'strata')
    const parent = join(base, 'components', 'control')
    const previous = join(parent, '0.1.94')
    const active = join(parent, '0.1.96')
    const original = join(base, 'terminal', 'current')
    for (const root of [active, previous, original]) {
      for (const sub of ['tools','serve','python/bin']) mkdirSync(join(root, sub), { recursive:true })
      for (const file of ['setup.py','tools/strata_mcp.py','serve/server.py','strata.py',win ? 'python/python.exe' : 'python/bin/python3']) {
        writeFileSync(join(root, file), '')
      }
    }
    const marker = join(parent, 'active.json')
    const markerContents = JSON.stringify({ folder:'0.1.96', version:'0.1.96' })
    writeFileSync(marker, markerContents)
    mkdirSync(join(base, 'components', '.updates'), { recursive:true })
    const state = join(base, 'components', '.updates', 'state.json')
    writeFileSync(state, JSON.stringify({ control:{ previous:{ folder:'0.1.94',version:'0.1.94',sha256:'a'.repeat(64) } } }))
    writeFileSync(join(previous, 'BUNDLE.json'), JSON.stringify({ component:'strata-control',version:'0.1.94' }))
    expect(discoverStrata()).toMatchObject({ root:previous, packaged:true, installRoot:join(base, 'install') })
    expect(readFileSync(marker, 'utf8')).toBe(markerContents)
    // A valid new release must still win over the fallback.
    writeFileSync(join(active, 'BUNDLE.json'), JSON.stringify({ component:'strata-control',version:'0.1.96' }))
    expect(discoverStrata().root).toBe(active)
    // A correct-looking manifest is not enough if the required MCP entry point is missing.
    rmSync(join(active, 'tools', 'strata_mcp.py'))
    expect(discoverStrata().root).toBe(previous)
    // Never trust a pointer outside the verified, versioned components directory.
    writeFileSync(state, JSON.stringify({ control:{ previous:{ folder:'../0.1.94',version:'0.1.94',sha256:'a'.repeat(64) } } }))
    expect(discoverStrata().root).toBe(original)
  } finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive:true,force:true })
  }
})
