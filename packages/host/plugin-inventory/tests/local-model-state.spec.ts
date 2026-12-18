import { describe, expect, it, vi } from 'vitest'
import { createLocalModelPaths, isManagedLocalModelPath } from '../src/local-model/paths.js'
import { createLocalModelStateStore } from '../src/local-model/state.js'

describe('Phoenix Local paths', () => {
  it('keeps managed artifacts inside the configured root', () => {
    const paths = createLocalModelPaths('C:\\PhoenixData\\local-models', 'win32')
    expect(paths.root).toBe('C:\\PhoenixData\\local-models')
    expect(isManagedLocalModelPath(paths, 'C:\\PhoenixData\\local-models\\models\\model.gguf')).toBe(true)
    expect(isManagedLocalModelPath(paths, 'C:\\Windows\\System32\\something.dll')).toBe(false)
  })
})

describe('Phoenix Local state', () => {
  it('preserves valid RustingStrata exclusions across a save and load', async () => {
    let data = ''
    const store = createLocalModelStateStore({ statePath: '/phoenix/state.json',
      readFile: vi.fn(async () => data),
      writeFile: vi.fn(async (_path: string, value: string) => { data = value }),
      rename: vi.fn(), mkdir: vi.fn(),
    })
    await store.save({ mode: 'on-demand', selectedModelId: 'other', installedModelIds: [],
      rustingStrataExcludedIds: ['rustingstrata:gguf-shared', 'rustingstrata:gguf-shared', 'strata:other'] })
    expect((await store.load()).rustingStrataExcludedIds).toEqual(['rustingstrata:gguf-shared'])
  })

  it('restores valid model context choices and ignores malformed values', async () => {
    const store = createLocalModelStateStore({ statePath: '/phoenix/state.json',
      readFile: vi.fn().mockResolvedValue(JSON.stringify({ contextPreferences: { first: 'max', second: 8192, third: 'auto', bad: -1, other: {} } })),
      writeFile: vi.fn(), rename: vi.fn(), mkdir: vi.fn(),
    })
    await expect(store.load()).resolves.toMatchObject({ contextPreferences: { first: 'max', second: 8192, third: 'auto' } })
    expect((await store.load()).contextPreferences?.['bad']).toBeUndefined()
    expect((await store.load()).contextPreferences?.['other']).toBeUndefined()
  })
  it('defaults to on-demand with the recommended model selected', async () => {
    const readFile = vi.fn().mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    const store = createLocalModelStateStore({
      statePath: '/phoenix/local-models/state.json',
      readFile,
      writeFile: vi.fn(),
      rename: vi.fn(),
      mkdir: vi.fn(),
    })

    await expect(store.load()).resolves.toEqual({
      mode: 'on-demand',
      selectedModelId: 'qwen3.5-2b-ollama-q4-k-m',
      installedModelIds: [],
      thinking: false,
    })
  })

  it('migrates the unused legacy Qwen default to Ollama Qwen 2B', async () => {
    const store = createLocalModelStateStore({
      statePath: '/phoenix/local-models/state.json',
      readFile: vi.fn().mockResolvedValue(JSON.stringify({
        mode: 'on-demand',
        selectedModelId: 'qwen3.5-4b-q4-k-m',
        installedModelIds: [],
      })),
      writeFile: vi.fn(),
      rename: vi.fn(),
      mkdir: vi.fn(),
    })

    await expect(store.load()).resolves.toEqual({
      mode: 'on-demand',
      selectedModelId: 'qwen3.5-2b-ollama-q4-k-m',
      installedModelIds: [],
      thinking: false,
    })
  })

  it('migrates an unused Gemma default without removing its files', async () => {
    const store = createLocalModelStateStore({
      statePath: '/phoenix/local-models/state.json',
      readFile: vi.fn().mockResolvedValue(JSON.stringify({
        schema: 2,
        mode: 'always-on',
        selectedModelId: 'gemma-4-e2b-it-q4-0',
        installedModelIds: [],
      })),
      writeFile: vi.fn(),
      rename: vi.fn(),
      mkdir: vi.fn(),
    })
    await expect(store.load()).resolves.toMatchObject({
      selectedModelId: 'qwen3.5-2b-ollama-q4-k-m',
    })
  })

  it('preserves an installed Gemma selection to avoid silently replacing user data', async () => {
    const store = createLocalModelStateStore({
      statePath: '/phoenix/local-models/state.json',
      readFile: vi.fn().mockResolvedValue(JSON.stringify({
        schema: 2,
        mode: 'on-demand',
        selectedModelId: 'gemma-4-e2b-it-q4-0',
        installedModelIds: ['gemma-4-e2b-it-q4-0'],
      })),
      writeFile: vi.fn(),
      rename: vi.fn(),
      mkdir: vi.fn(),
    })
    await expect(store.load()).resolves.toMatchObject({
      selectedModelId: 'gemma-4-e2b-it-q4-0',
      installedModelIds: ['gemma-4-e2b-it-q4-0'],
    })
  })

  it('preserves an explicit Qwen choice written by the new state schema before installation', async () => {
    const store = createLocalModelStateStore({
      statePath: '/phoenix/local-models/state.json',
      readFile: vi.fn().mockResolvedValue(JSON.stringify({
        schema: 2,
        mode: 'on-demand',
        selectedModelId: 'qwen3.5-4b-q4-k-m',
        installedModelIds: [],
      })),
      writeFile: vi.fn(),
      rename: vi.fn(),
      mkdir: vi.fn(),
    })

    await expect(store.load()).resolves.toEqual({
      mode: 'on-demand',
      selectedModelId: 'qwen3.5-4b-q4-k-m',
      installedModelIds: [],
      thinking: false,
    })
  })

  it('preserves Qwen when it is already installed', async () => {
    const store = createLocalModelStateStore({
      statePath: '/phoenix/local-models/state.json',
      readFile: vi.fn().mockResolvedValue(JSON.stringify({
        mode: 'on-demand',
        selectedModelId: 'qwen3.5-4b-q4-k-m',
        installedModelIds: ['qwen3.5-4b-q4-k-m'],
      })),
      writeFile: vi.fn(),
      rename: vi.fn(),
      mkdir: vi.fn(),
    })

    await expect(store.load()).resolves.toEqual({
      mode: 'on-demand',
      selectedModelId: 'qwen3.5-4b-q4-k-m',
      installedModelIds: ['qwen3.5-4b-q4-k-m'],
      thinking: false,
    })
  })

  it('persists atomically through a temporary file and rename', async () => {
    const writeFile = vi.fn().mockResolvedValue(undefined)
    const rename = vi.fn().mockResolvedValue(undefined)
    const mkdir = vi.fn().mockResolvedValue(undefined)
    const store = createLocalModelStateStore({
      statePath: '/phoenix/local-models/state.json',
      readFile: vi.fn(),
      writeFile,
      rename,
      mkdir,
    })

    await store.save({
      mode: 'off',
      selectedModelId: 'qwen3.5-2b-ollama-q4-k-m',
      installedModelIds: [],
    })

    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(String(writeFile.mock.calls[0]?.[0])).toContain('state.json.tmp-')
    expect(rename).toHaveBeenCalledWith(expect.stringContaining('state.json.tmp-'), '/phoenix/local-models/state.json')
  })
})
