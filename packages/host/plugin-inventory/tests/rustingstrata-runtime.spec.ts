import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createLocalModelPaths } from '../src/local-model/paths.ts'
import { admitRustingStrataMemory, listRustingStrataModels, parseRustingStrataTelemetry, RUSTINGSTRATA_RTX3060_BASELINE, RUSTINGSTRATA_START_TIMEOUT_MS, rustingStrataLaunchArgs, rustingStrataStartupTimeout } from '../src/local-model/rustingstrata-runtime.ts'

describe('RustingStrata experimental launch', () => {
  it('skips absent optional model files silently but diagnoses invalid files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rusting-optional-profile-'))
    const paths = createLocalModelPaths(root)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('LOCALAPPDATA', join(root, 'platform-data'))
    vi.stubEnv('XDG_DATA_HOME', join(root, 'platform-data'))
    try {
      expect(await listRustingStrataModels(paths)).toEqual([])
      expect(warn).not.toHaveBeenCalled()
      await mkdir(paths.modelsDir)
      await writeFile(join(paths.modelsDir, 'trunk40-GSQ-RCO-IQ3_XXS.gguf'), 'invalid')
      expect(await listRustingStrataModels(paths)).toEqual([])
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        '[RustingStrata] profile discovery skipped root:',
        paths.modelsDir,
        'RustingStrata artifact does not match the experimental profile.',
      )
    } finally {
      warn.mockRestore()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })
  it('launches a standalone GGUF with its own alias and no invented PLE', () => {
    const args = rustingStrataLaunchArgs(8082, 'second.gguf', undefined, 'cache.bin',
      RUSTINGSTRATA_RTX3060_BASELINE, 'phoenix-rustingstrata-gguf-a1')
    expect(args).not.toContain('--ple')
    expect(args[args.indexOf('--alias') + 1]).toBe('phoenix-rustingstrata-gguf-a1')
  })
  it('extends the startup budget only for the native initial CUDA compilation', () => {
    expect(rustingStrataStartupTimeout('')).toBe(300_000)
    expect(rustingStrataStartupTimeout('[18:51:12] compiling CUDA kernels for sm_86 with NVRTC 12.9 (first run only)')).toBe(1_200_000)
    expect(rustingStrataStartupTimeout('loading the model; compiling something else')).toBe(300_000)
  })
  it('bounds first boot, including model warm-up, to five minutes', () => {
    expect(RUSTINGSTRATA_START_TIMEOUT_MS).toBe(5 * 60_000)
  })
  it('pins CUDA, full context, stable thinking and no expert skipping on loopback', () => {
    const args = rustingStrataLaunchArgs(8082, 'model.gguf', 'ple.gguf', 'prompt.bin')
    const flag = (name: string) => args[args.indexOf(name) + 1]
    expect(flag('--addr')).toBe('127.0.0.1:8082')
    expect(flag('--backend')).toBe('cuda')
    expect(flag('--ctx')).toBe('200000')
    expect(flag('--ple')).toBe('ple.gguf')
    expect(flag('--tail-skip')).toBe('0')
    expect(flag('--reasoning-effort')).toBe('high')
    expect(args).not.toContain('--api-key')
    expect(() => rustingStrataLaunchArgs(0, 'm', 'p', 'c')).toThrow()
  })
  it('launches the requested bounded window without changing reasoning', () => {
    const profile = { ...RUSTINGSTRATA_RTX3060_BASELINE, contextWindow: 32768 }
    const args = rustingStrataLaunchArgs(8082, 'm', 'p', 'c', profile)
    expect(args[args.indexOf('--ctx') + 1]).toBe('32768')
    expect(args[args.indexOf('--think') + 1]).toBe('true')
    expect(() => {
      rustingStrataLaunchArgs(8082, 'm', 'p', 'c', { ...profile, contextWindow: 200001 })
    }).toThrow()
  })
  it('exposes only validated measurements, not paths or content', () => {
    const complete = { model:'exact', finish:'stop', prompt_tokens:900, cached_tokens:600, completion_tokens:200,
      prefill_ms:500, decode_ms:2500, content:'private response' }
    const base = { model:'exact', backend:'cuda', ctx:200000, loading:false, unloaded:false,
      vram:[400, 800], ram_cap:1000, experts:[90, 10], key:'private key', path:'private path' }
    expect(parseRustingStrataTelemetry({ ...base, recent:[complete, { ...complete, finish:'cut' }] }, 'exact'))
      .toEqual({ backend:'cuda', contextWindow:200000, vramUsedBytes:400, vramTotalBytes:800, ramCapBytes:1000,
        expertHits:90, expertMisses:10, lastRates:{ prefill:600, decode:80 } })
    expect(parseRustingStrataTelemetry({ ...base, backend:'cpu' }, 'exact')).toBeUndefined()
    expect(parseRustingStrataTelemetry({ ...base, loading:true }, 'exact')).toBeUndefined()
    expect(parseRustingStrataTelemetry({ ...base, recent:[complete] }, 'other')).toBeUndefined()
    expect(parseRustingStrataTelemetry({ ...base, recent:[{ ...complete, cached_tokens:1000, decode_ms:0 }] }, 'exact'))
      .not.toHaveProperty('lastRates')
  })
  it('does not silently fall back to CPU or overcommit host memory', () => {
    const gib = 1024 ** 3
    expect(() => { admitRustingStrataMemory(25 * gib) }).toThrow()
    expect(() => { admitRustingStrataMemory(2 * gib, 12 * gib) }).toThrow()
    expect(() => { admitRustingStrataMemory(25 * gib, 1 * gib) }).toThrow()
    expect(() => { admitRustingStrataMemory(25 * gib, 10 * gib) }).not.toThrow()
  })
})
