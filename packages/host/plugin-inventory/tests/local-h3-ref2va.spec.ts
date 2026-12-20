import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configuredRef2vaRoot, loadRef2vaWorker, readRef2vaGuide } from '../src/local-h3-ref2va.ts'
import { loadQwenTrialWorker } from '../src/qwen-image-trial.ts'

const state = vi.hoisted(() => ({ marker: '', incomplete: '', missing: true }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync(path: Parameters<typeof actual.readFileSync>[0], ...args: [] | [null | BufferEncoding]) {
      if (!String(path).endsWith('video-ref2va-root.txt')) return actual.readFileSync(path, args[0])
      if (state.missing) throw new Error('marker missing')
      return state.marker
    },
    statSync: vi.fn((path: string) => ({ isFile: () => !path.endsWith(state.incomplete || '___never___') })),
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  state.marker = ''
  state.incomplete = ''
  state.missing = true
})

describe('existing Ref2VA installation', () => {
  const windows = (): void => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }) as NodeJS.Process)
  }

  it('does not probe it on non-Windows hosts', () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }) as NodeJS.Process)
    expect(configuredRef2vaRoot()).toBeUndefined()
  })

  it('requires an explicit, absolute owner setting with the runtime and weights present', () => {
    windows()
    expect(configuredRef2vaRoot()).toBeUndefined()
    state.missing = false
    state.marker = 'runtime'
    expect(configuredRef2vaRoot()).toBeUndefined()
    state.marker = '/not-a-windows-drive'
    expect(configuredRef2vaRoot()).toBeUndefined()
    state.marker = '\uFEFFC:/already-installed \n'
    expect(configuredRef2vaRoot()).toBe('C:/already-installed')
    for (const part of ['python.exe', 'main.py', 'b30-49-int8.safetensors']) {
      state.incomplete = part
      expect(configuredRef2vaRoot()).toBeUndefined()
    }
  })

  it('loads both required worker modules without launching anything', async () => {
    const video = await loadRef2vaWorker()
    const image = await loadQwenTrialWorker()
    expect(typeof video.verifyRef2va).toBe('function')
    expect(typeof video.renderRef2va).toBe('function')
    expect(typeof image.verifyQwenTrial).toBe('function')
    expect(typeof image.runQwenTrial).toBe('function')
  })
})

it('only reads a bounded WAV named at the workspace root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-h3-guide-'))
  try {
    const signal = new AbortController().signal
    const data = Buffer.alloc(48, 42)
    await writeFile(join(root, 'Mi voz.wav'), data)
    expect(await readRef2vaGuide(root, 'Mi voz.wav', signal)).toEqual(data)
    await expect(readRef2vaGuide(root, '../Mi voz.wav', signal)).rejects.toThrow(/nombre/)
    await expect(readRef2vaGuide(root, 'CON.wav', signal)).rejects.toThrow(/nombre/)
    await expect(readRef2vaGuide(root, 'Mi voz.wav', AbortSignal.abort())).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
