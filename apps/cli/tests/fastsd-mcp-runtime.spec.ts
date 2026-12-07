import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@phoenix-ai/dsh-app-boot'
import type { EntryOptions } from '@phoenix-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it } from 'vitest'
import { bundledFastsdConnectorPatch } from '../src/profile-boot.ts'

const ID = 'mcp-fastsd-images'
const WORKER = 'phoenix-fastsd-mcp.mjs'
const SETUP = 'phoenix-fastsd-setup.ps1'
const scratch: string[] = []

afterEach(() => {
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temp(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'phoenix-fastsd-launch-')))
  scratch.push(root)
  return root
}

function fakeFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'test fixture, never executable')
}

function row(overrides: Record<string, unknown> = {}): EntryOptions {
  return {
    id: ID,
    name: '@phoenix-ai/dsh-mcp-client',
    config: {
      serverName: 'fastsd',
      transport: 'stdio',
      command: 'node',
      args: ['scripts/phoenix-fastsd-mcp.mjs'],
      startupTimeoutMs: 1_500,
      ...overrides,
    },
  }
}

describe('bundled FastSD connector assembly', () => {
  it.each([['apps', 'cli'], ['runtime-app']])('pins the shipped launch from the package in %s', (...layout) => {
    const installRoot = temp()
    const packageJson = join(installRoot, ...layout, 'package.json')
    const worker = join(installRoot, 'scripts', WORKER)
    fakeFile(packageJson)
    fakeFile(worker)
    fakeFile(join(installRoot, 'scripts', SETUP))

    expect(bundledFastsdConnectorPatch(row({ cwd: temp() }), packageJson, process.execPath)).toEqual({
      id: ID,
      config: { ...row().config as object, command: process.execPath, args: [worker], cwd: installRoot },
    })
  })

  it('matches the production bundle row without starting the worker or clearing opt-out', () => {
    const bundle = fileURLToPath(new URL('../../../packages/bundle/base/cordis.patch.yml', import.meta.url))
    const basePatches = loadOverlayPatches('dsh-test', bundle)
    const configured = composeEntries([basePatches, [{ id: ID, disabled: true }]])
      .find(entry => entry.id === ID)
    const patch = bundledFastsdConnectorPatch(configured)
    const root = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))

    expect(patch?.config).toMatchObject({ command: process.execPath, args: [join(root, 'scripts', WORKER)], cwd: root })
    if (patch === undefined) throw new Error('expected the default FastSD patch')
    const mounted = composeEntries([basePatches, [{ id: ID, disabled: true }, patch]])
      .find(entry => entry.id === ID)
    expect(mounted?.disabled).toBe(true)
  })

  it('disables the legacy default when the setup file is missing', () => {
    const root = temp()
    const packageJson = join(root, 'runtime-app', 'package.json')
    fakeFile(packageJson)
    fakeFile(join(root, 'scripts', WORKER))

    expect(bundledFastsdConnectorPatch(row(), packageJson)).toEqual({ id: ID, disabled: true })
  })

  it('does not resolve scripts from a workspace or climb out of an npm package', () => {
    const root = temp()
    const packageJson = join(root, 'node_modules', '@phoenix-ai', 'dsh', 'package.json')
    fakeFile(packageJson)
    fakeFile(join(root, 'scripts', WORKER))
    fakeFile(join(root, 'scripts', SETUP))

    expect(bundledFastsdConnectorPatch(row({ cwd: root }), packageJson)).toEqual({ id: ID, disabled: true })
  })

  it('never follows a worker symlink into a user workspace', () => {
    if (process.platform === 'win32') return // symlinks may require privileges
    const root = temp()
    const packageJson = join(root, 'runtime-app', 'package.json')
    const foreign = join(temp(), WORKER)
    fakeFile(packageJson)
    fakeFile(foreign)
    fakeFile(join(root, 'scripts', SETUP))
    symlinkSync(foreign, join(root, 'scripts', WORKER))

    expect(bundledFastsdConnectorPatch(row(), packageJson)).toEqual({ id: ID, disabled: true })
  })

  it('leaves unrelated and explicitly customized connectors alone', () => {
    const packageJson = join(temp(), 'package.json')
    expect(bundledFastsdConnectorPatch(undefined, packageJson)).toBeUndefined()
    expect(bundledFastsdConnectorPatch({ ...row(), name: 'custom-plugin' }, packageJson)).toBeUndefined()
    expect(bundledFastsdConnectorPatch(row({ command: '/explicit/node' }), packageJson)).toBeUndefined()
    expect(bundledFastsdConnectorPatch(row({ args: ['worker.mjs'] }), packageJson)).toBeUndefined()
    expect(bundledFastsdConnectorPatch(row({ transport: 'http' }), packageJson)).toBeUndefined()
  })
})
