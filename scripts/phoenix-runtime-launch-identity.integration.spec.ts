import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const source = readFileSync(resolve('scripts/phoenix-windows-supervisor.mjs'), 'utf8')
const begin = source.indexOf('function compiledRuntimeEntrypoint(path)')
const end = source.indexOf('function runtimeNodeArgs(path, args)', begin)
function gitValue(root: string, args: string[]) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

interface LaunchIdentity {
  sourceHead: string
  entrypointPath: string
  entrypointSha256: string
  compiled: boolean
}
interface LaunchRule {
  runtimeLaunchIdentity(path: string): LaunchIdentity | undefined
  assertRuntimeLaunchIdentity(path: string, expected: LaunchIdentity | null | undefined): void
}

function fixture(run: (root: string, bin: string, rule: LaunchRule) => void) {
  const root = mkdtempSync(join(tmpdir(), 'phoenix-launch-identity-'))
  try {
    gitValue(root, ['init'])
    gitValue(root, ['config', 'user.name', 'Identity fixture'])
    gitValue(root, ['config', 'user.email', 'identity@example.invalid'])
    writeFileSync(join(root, '.gitignore'), 'apps/cli/lib/\n')
    writeFileSync(join(root, 'source.txt'), 'source A')
    gitValue(root, ['add', '.'])
    gitValue(root, ['commit', '-m', 'Source A'])
    const bin = join(root, 'apps', 'cli', 'lib', 'bin.js')
    mkdirSync(join(root, 'apps', 'cli', 'lib'), { recursive: true })
    writeFileSync(bin, 'console.log("Host A")')
    expect(begin).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(begin)
    const rule = runInNewContext(source.slice(begin, end) + '\n({ runtimeLaunchIdentity, assertRuntimeLaunchIdentity })', {
      gitValue, existsSync, join, runtimePathKey: resolve, createHash, readFileSync,
    }) as LaunchRule
    run(root, bin, rule)
  } finally { rmSync(root, { recursive: true, force: true }) }
}

describe('supervisor launch identity with real Git and compiled executable', () => {
  it('rejects a different executable at the same source commit and reports both exact SHAs', () => fixture((root, bin, rule) => {
    const expected = rule.runtimeLaunchIdentity(root)
    if (!expected) throw new Error('Fixture launch identity missing')
    expect(expected.sourceHead).toBe(gitValue(root, ['rev-parse', 'HEAD']))
    expect(spawnSync(process.execPath, [bin], { encoding: 'utf8' }).stdout.trim()).toBe('Host A')
    expect(() => rule.assertRuntimeLaunchIdentity(root, expected)).not.toThrow()
    expect(() => rule.assertRuntimeLaunchIdentity(root, null)).toThrow('Host launch identity mismatch')
    writeFileSync(bin, 'console.log("Host B")')
    const observed = rule.runtimeLaunchIdentity(root)
    if (!observed) throw new Error('Fixture launch identity missing')
    expect(observed.sourceHead).toBe(expected.sourceHead)
    expect(observed.entrypointSha256).not.toBe(expected.entrypointSha256)
    expect(() => rule.assertRuntimeLaunchIdentity(root, expected)).toThrow(expected.entrypointSha256)
    expect(() => rule.assertRuntimeLaunchIdentity(root, expected)).toThrow(observed.entrypointSha256)
  }))

  it('rejects a different HEAD even if the executable bytes did not change', () => fixture((root, _bin, rule) => {
    const expected = rule.runtimeLaunchIdentity(root)
    if (!expected) throw new Error('Fixture launch identity missing')
    gitValue(root, ['commit', '--allow-empty', '-m', 'Source B'])
    const observed = rule.runtimeLaunchIdentity(root)
    if (!observed) throw new Error('Fixture launch identity missing')
    expect(observed.entrypointSha256).toBe(expected.entrypointSha256)
    expect(() => rule.assertRuntimeLaunchIdentity(root, expected)).toThrow(expected.sourceHead)
    expect(() => rule.assertRuntimeLaunchIdentity(root, expected)).toThrow(observed.sourceHead)
  }))

  it('rejects a missing executable rather than producing a healthy attestation', () => fixture((root, bin, rule) => {
    const expected = rule.runtimeLaunchIdentity(root)
    rmSync(bin)
    expect(rule.runtimeLaunchIdentity(root)).toBeUndefined()
    expect(() => rule.assertRuntimeLaunchIdentity(root, expected)).toThrow('observed null')
  }))
})
