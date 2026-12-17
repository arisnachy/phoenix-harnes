import { describe, expect, it } from 'vitest'
import { admitRustingStrataMemory, RUSTINGSTRATA_START_TIMEOUT_MS, rustingStrataLaunchArgs } from '../src/local-model/rustingstrata-runtime.ts'

describe('RustingStrata experimental launch', () => {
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
  it('does not silently fall back to CPU or overcommit host memory', () => {
    const gib = 1024 ** 3
    expect(() => admitRustingStrataMemory(20 * gib)).toThrow()
    expect(() => admitRustingStrataMemory(19 * gib, 12 * gib)).toThrow()
    expect(() => admitRustingStrataMemory(20 * gib, 9 * gib)).toThrow()
    expect(() => admitRustingStrataMemory(20 * gib, 10 * gib)).not.toThrow()
  })
})
