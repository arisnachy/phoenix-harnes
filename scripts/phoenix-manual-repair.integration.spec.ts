import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const script = resolve('repair-phoenix.ps1')

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

function withRuntime(run: (root: string, previous: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'phoenix-manual-repair-'))
  try {
    git(root, 'init', '-b', 'stable')
    git(root, 'config', 'user.name', 'Repair fixture')
    git(root, 'config', 'user.email', 'fixture@example.invalid')
    git(root, 'remote', 'add', 'origin', 'https://github.com/arisnachy/phoenix-harnes.git')
    writeFileSync(join(root, '.gitignore'), '.phoenix-managed-install\n')
    writeFileSync(join(root, '.phoenix-managed-install'), 'managed\n')
    writeFileSync(join(root, 'version.txt'), 'original\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'Previous fixture')
    run(root, git(root, 'rev-parse', 'HEAD'))
  } finally { rmSync(root, { recursive: true, force: true }) }
}

function repair(root: string, duringFetch = '') {
  // Real Git is used for all repository operations; the only remote operation
  // is redirected to the same local fixture, then a deterministic race fires.
  const command = [
    'function git {',
    '  if ($args -contains "fetch") {',
    '    & git.exe -C $env:TEST_RUNTIME fetch $env:TEST_RUNTIME stable:refs/remotes/origin/stable',
    '    if ($LASTEXITCODE -eq 0 -and $env:TEST_DURING_FETCH) { & ([scriptblock]::Create($env:TEST_DURING_FETCH)) }',
    '  } else { & git.exe @args }',
    '}',
    'function corepack { throw "Build must not be reached on an unsafe repair" }',
    '& $env:TEST_SCRIPT -RuntimeRoot $env:TEST_RUNTIME',
  ].join('\n')
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    encoding: 'utf8',
    env: { ...process.env, TEST_RUNTIME: root, TEST_SCRIPT: script, TEST_DURING_FETCH: duringFetch },
  })
}

describe.skipIf(process.platform !== 'win32')('manual managed repair with real Git', () => {
  it('does not discard tracked or untracked local edits', () => withRuntime((root, previous) => {
    writeFileSync(join(root, 'version.txt'), 'local edit\n')
    writeFileSync(join(root, 'new.txt'), 'private draft\n')
    const result = repair(root)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('runtime has local changes')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(previous)
    expect(readFileSync(join(root, 'version.txt'), 'utf8')).toBe('local edit\n')
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('private draft\n')
  }))

  it('refuses an otherwise clean feature branch', () => withRuntime((root, previous) => {
    git(root, 'checkout', '-b', 'feature')
    const result = repair(root)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('expected the managed stable branch')
    expect(git(root, 'branch', '--show-current')).toBe('feature')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(previous)
  }))

  it('protects a tracked edit introduced while fetch runs', () => withRuntime((root, previous) => {
    const result = repair(root, 'Set-Content -LiteralPath (Join-Path $env:TEST_RUNTIME "version.txt") -Value "concurrent edit"')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('runtime has local changes')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(previous)
    expect(readFileSync(join(root, 'version.txt'), 'utf8')).toContain('concurrent edit')
  }))

  it('protects a commit introduced while fetch runs', () => withRuntime((root, previous) => {
    const result = repair(root, '& git.exe -C $env:TEST_RUNTIME commit --allow-empty -m "Concurrent fixture"')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('runtime HEAD changed during repair')
    expect(git(root, 'rev-parse', 'HEAD')).not.toBe(previous)
    expect(git(root, 'log', '-1', '--format=%s')).toBe('Concurrent fixture')
  }))

  it('retains the prior source as a recovery ref before rebuild starts', () => withRuntime((root, previous) => {
    const result = repair(root)
    expect(result.stderr).toContain('Build must not be reached')
    expect(git(root, 'for-each-ref', '--format=%(objectname)', 'refs/phoenix/recovery')).toBe(previous)
    expect(readFileSync(join(root, '.phoenix-managed-install'), 'utf8')).toBe('managed\n')
  }))
  it('preserves a coordinated restart request without resetting or clearing it', () => withRuntime((root, previous) => {
    const marker = join(root, '.git', 'phoenix-host-restart-request.json')
    writeFileSync(marker, '{"schema":1}\n')
    const result = repair(root)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('coordinated update or restart pending')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(previous)
    expect(existsSync(marker)).toBe(true)
    expect(readFileSync(marker, 'utf8')).toBe('{"schema":1}\n')
  }))
})
