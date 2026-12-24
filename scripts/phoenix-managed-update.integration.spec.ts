/** Exercise the updater with real local Git and a synthetic offline build. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const updater = resolve('scripts/phoenix-managed-update.mjs')
const mediaWorkers = [
  'phoenix-qwen-image-trial.mjs',
  'phoenix-ref2va-worker.mjs',
  'phoenix-ref2va-workflow.mjs',
  'phoenix-ref2va-verified-assets.mjs',
]
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_COUNT: '0',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'PHOENIX CI',
  GIT_AUTHOR_EMAIL: 'ci@example.invalid',
  GIT_COMMITTER_NAME: 'PHOENIX CI',
  GIT_COMMITTER_EMAIL: 'ci@example.invalid',
}

function write(path: string, content: string, executable = false): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, { mode: executable ? 0o755 : 0o644 })
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr || result.error?.message}`)
  return result.stdout.trim()
}

function makeFixture(sandbox: string) {
  const source = join(sandbox, 'github.com', 'phoenix-fixture', 'local-update')
  const installed = join(sandbox, 'Synthetic installation')
  const profile = join(sandbox, 'Synthetic profile')
  const toolchain = join(sandbox, 'Offline tools')
  mkdirSync(source, { recursive: true })
  git(source, 'init', '--initial-branch=stable')
  write(join(source, '.gitignore'), '/apps/cli/lib/\n/.phoenix-managed-install\n')
  write(join(source, 'package.json'), JSON.stringify({ packageManager: 'pnpm@11.7.0' }))
  write(join(source, 'version.txt'), 'previous')
  // Use the real shipped modules, not stub exports. The renderers are imported,
  // not executed: the fixture is offline and does not allocate a GPU.
  for (const file of mediaWorkers) {
    write(join(source, 'scripts', file), readFileSync(resolve('scripts', file), 'utf8'))
  }
  git(source, 'add', '.')
  git(source, 'commit', '-m', 'Previous fixture')
  const previous = git(source, 'rev-parse', 'HEAD')
  git(sandbox, 'clone', '--branch', 'stable', source, installed)
  write(join(installed, '.phoenix-managed-install'), 'synthetic-fixture\n')

  write(join(source, 'version.txt'), 'candidate')
  git(source, 'commit', '-am', 'Candidate fixture')
  const candidate = git(source, 'rev-parse', 'HEAD')
  git(source, 'switch', '-c', 'phoenix/update-channel')
  write(join(source, '.phoenix/channel/stable.json'), JSON.stringify({
    schema: 1, product: 'PHOENIX', channel: 'stable', sourceBranch: 'stable',
    sourceCommit: candidate, publishedAt: '2026-12-05T00:00:00Z',
  }))
  git(source, 'add', '.')
  git(source, 'commit', '-m', 'Fixture channel')

  const session = join(profile, 'sessions', 'test-session.jsonl')
  const settings = join(profile, 'settings.json')
  const original = '{"id":"test-session","message":"preserve this session"}\n'
  write(session, original)
  write(settings, '{"theme":"test"}\n')
  const qwenRoot = join(sandbox, 'Existing Qwen')
  const videoRoot = join(sandbox, 'Existing Ref2VA')
  const qwenMarker = join(profile, 'qwen-image-trial-root.txt')
  const videoMarker = join(profile, 'video-ref2va-root.txt')
  const qwenMarkerModel = join(qwenRoot, 'verified-models', 'fixture.gguf')
  const videoMarkerModel = join(videoRoot, 'models', 'fixture.safetensors')
  write(qwenMarker, qwenRoot + '\n')
  write(videoMarker, videoRoot + '\n')
  write(qwenMarkerModel, 'existing-qwen-fixture')
  write(videoMarkerModel, 'existing-ref2va-fixture')
  const probe = join(toolchain, 'media-probe.mjs')
  write(probe, `
    import { join } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const load = file => import(pathToFileURL(join(process.cwd(), 'scripts', file)).href);
    const qwen = await load('phoenix-qwen-image-trial.mjs');
    const video = await load('phoenix-ref2va-worker.mjs');
    if (typeof qwen.runQwenTrial !== 'function' || typeof video.renderRef2va !== 'function') {
      throw new Error('Missing local media worker exports');
    }
  `)
  write(join(toolchain, 'build.mjs'), `
    import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { spawnSync } from 'node:child_process';
    const version = readFileSync('version.txt', 'utf8');
    if (process.env.FAIL_LIVE_FIXTURE === '1' && version === 'candidate'
        && existsSync('.phoenix-managed-install')) {
      console.error('Injected live fixture build failure');
      process.exit(7);
    }
    if (process.env.RACE_FIXTURE === 'preflight-head' && !existsSync('.phoenix-managed-install')) {
      const r = spawnSync('git', ['commit', '--allow-empty', '-m', 'Concurrent commit'], { cwd: process.env.FIXTURE_INSTALLED, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
    }
    if (process.env.RACE_FIXTURE === 'live-dirty' && existsSync('.phoenix-managed-install') && version === 'candidate') {
      writeFileSync('version.txt', 'concurrent local edit');
      process.exit(7);
    }
    mkdirSync('apps/cli/lib', { recursive: true });
    writeFileSync('apps/cli/lib/bin.js', 'console.log(' + JSON.stringify(version) + ')');
  `)
  if (process.platform === 'win32') {
    write(join(toolchain, 'corepack.cmd'), [
      '@echo off',
      'if "%~1"=="--version" exit /b 0',
      'if not "%~1"=="pnpm@11.7.0" exit /b 97',
      'if "%~2"=="install" exit /b 0',
      'if not "%~2"=="run" exit /b 97',
      'node "%~dp0build.mjs"',
      'exit /b %errorlevel%',
    ].join('\r\n') + '\r\n')
    write(join(toolchain, 'npm.cmd'), '@exit /b 98\r\n')
  } else {
    write(join(toolchain, 'corepack'), [
      '#!/bin/sh',
      '[ "$1" = "--version" ] && exit 0',
      '[ "$1" = "pnpm@11.7.0" ] || exit 97',
      '[ "$2" = "install" ] && exit 0',
      '[ "$2" = "run" ] || exit 97',
      'exec node "$(dirname "$0")/build.mjs"',
    ].join('\n') + '\n', true)
    write(join(toolchain, 'npm'), '#!/bin/sh\nexit 98\n', true)
  }
  return {
    installed, profile, toolchain, previous, candidate, session, settings, original,
    qwenRoot, videoRoot, qwenMarker, videoMarker, qwenMarkerModel, videoMarkerModel, probe,
  }
}

describe('managed updater with a local Git fixture', () => {
  it.each(['preflight-head', 'live-dirty'])('preserves concurrent work during %s', (race) => {
    const sandbox = mkdtempSync(join(tmpdir(), 'phoenix-managed-fixture-'))
    try {
      const f = makeFixture(sandbox)
      const inherited = Object.fromEntries(Object.entries(gitEnv).filter(([key]) => key.toLowerCase() !== 'path'))
      const currentPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
      const result = spawnSync(process.execPath, [updater, '--startup'], {
        cwd: f.installed, encoding: 'utf8', timeout: 30_000, windowsHide: true,
        env: { ...inherited, PATH: [f.toolchain, dirname(process.execPath), currentPath].join(delimiter),
          DSH_HOME: f.profile, PHOENIX_AUTO_UPDATE: '1', PHOENIX_UPDATE_REPOSITORY: 'phoenix-fixture/local-update',
          PHOENIX_UPDATE_MODE: 'auto', FIXTURE_INSTALLED: f.installed, RACE_FIXTURE: race },
      })
      if (race === 'preflight-head') {
        expect(result.status, result.stderr).toBe(13)
        expect(git(f.installed, 'log', '-1', '--format=%s')).toBe('Concurrent commit')
        expect(readFileSync(join(f.installed, 'version.txt'), 'utf8')).toBe('previous')
      } else {
        expect(result.status, result.stderr).toBe(12)
        expect(readFileSync(join(f.installed, 'version.txt'), 'utf8')).toBe('concurrent local edit')
        expect(git(f.installed, 'rev-parse', 'HEAD')).toBe(f.candidate)
      }
      expect(readFileSync(f.session, 'utf8')).toBe(f.original)
    } finally { rmSync(sandbox, { recursive: true, force: true }) }
  }, 45_000)

  it.each([false, true])('preserves external model files and the profile (live build failure: %s)', (failLive) => {
    const sandbox = mkdtempSync(join(tmpdir(), 'phoenix-managed-fixture-'))
    try {
      const f = makeFixture(sandbox)
      const inherited = Object.fromEntries(Object.entries(gitEnv).filter(([key]) => key.toLowerCase() !== 'path'))
      const currentPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
      const result = spawnSync(process.execPath, [updater, '--startup'], {
        cwd: f.installed, encoding: 'utf8', timeout: 30_000, windowsHide: true,
        env: {
          ...inherited,
          PATH: [f.toolchain, dirname(process.execPath), currentPath].join(delimiter),
          DSH_HOME: f.profile,
          PHOENIX_AUTO_UPDATE: '1',
          PHOENIX_UPDATE_REPOSITORY: 'phoenix-fixture/local-update',
          PHOENIX_UPDATE_REMOTE: 'origin',
          PHOENIX_UPDATE_CHANNEL: 'phoenix/update-channel',
          PHOENIX_UPDATE_STABLE_BRANCH: 'stable',
          PHOENIX_UPDATE_MODE: 'auto',
          FAIL_LIVE_FIXTURE: failLive ? '1' : '0',
        },
      })
      expect(result.status, result.stderr || result.error?.message).toBe(failLive ? 13 : 0)
      if (failLive) expect(result.stderr).toContain('recovery succeeded')
      const retained = failLive ? f.previous : f.candidate
      expect(git(f.installed, 'rev-parse', 'HEAD')).toBe(retained)
      expect(git(f.installed, 'rev-parse', 'refs/phoenix/recovery/last-good')).toBe(retained)
      expect(readFileSync(f.session, 'utf8')).toBe(f.original)
      expect(readFileSync(f.settings, 'utf8')).toBe('{"theme":"test"}\n')
      expect(readFileSync(f.qwenMarker, 'utf8')).toBe(f.qwenRoot + '\n')
      expect(readFileSync(f.videoMarker, 'utf8')).toBe(f.videoRoot + '\n')
      expect(readFileSync(f.qwenMarkerModel, 'utf8')).toBe('existing-qwen-fixture')
      expect(readFileSync(f.videoMarkerModel, 'utf8')).toBe('existing-ref2va-fixture')
      const probe = spawnSync(process.execPath, [f.probe], { cwd: f.installed, encoding: 'utf8', windowsHide: true })
      expect(probe.status, probe.stderr || probe.error?.message).toBe(0)
      const version = spawnSync(process.execPath, ['apps/cli/lib/bin.js'], { cwd: f.installed, encoding: 'utf8' })
      expect(version.status).toBe(0)
      expect(version.stdout.trim()).toBe(failLive ? 'previous' : 'candidate')
      const state = JSON.parse(readFileSync(join(f.installed, '.git/phoenix-update-state.json'), 'utf8')) as unknown
      expect(state).toMatchObject(failLive
        ? { status: 'rolled-back', previous: f.previous, failedTarget: f.candidate }
        : { status: 'updated', previous: f.previous, current: f.candidate })
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  }, 45_000)
})
