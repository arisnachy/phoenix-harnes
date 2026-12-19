import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { callStrataTool } from '../src/local-model/strata-library.ts'
import { parseInstalledStrata, recoverOwnedStrata } from '../src/local-model/strata-runtime.ts'

vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: vi.fn(),
}))
vi.mock('../src/local-model/strata-library.ts', () => ({ callStrataTool: vi.fn() }))
vi.mock('../src/local-model/strata-manager.ts', () => ({ discoverStrata: () => ({ installRoot: '/test/strata' }) }))

const port = 8123
const pid = 3456
const model = parseInstalledStrata(
  { families: [{ sizes: [{ id: 'test', installed: true, on_this_pc: 'fits' }] }] },
  { installed: { models: [{ model: 'test', model_name: 'test', host: '127.0.0.1',
    api_key_set: false, ready: true, context: 8192, disk_bytes: 100 }] } },
)[0]!
const health = { service: 'strata', model: 'test', max_context: 8192, api_key: false, loaded: false }
const row = { model: 'test', port, url: 'http://127.0.0.1:8123', context: 8192, busy: false,
  loaded: false, api_key_required: false, activity: { queued: 0 }, started_by: 'this MCP server (pid 3456)' }
const status = (patch: object = {}) => ({ running: [{ ...row, ...patch }] })
const fetcher = vi.fn<typeof fetch>()
const response = (payload: object, statusCode = 200) => new Response(JSON.stringify(payload), { status: statusCode })

describe('exact Strata recovery on the next chat request', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetcher)
    vi.mocked(callStrataTool).mockResolvedValue(status())
    vi.mocked(readFile)
      .mockResolvedValueOnce(JSON.stringify({ port, pid, model: 'test', ident: 'owner' }))
      .mockResolvedValueOnce(JSON.stringify([model.id, 8192, port, pid, 'owner', model.profileHash ?? null, model.vision ?? null]))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('loads the same unloaded model once and independently verifies readiness', async () => {
    fetcher.mockResolvedValueOnce(response(health)).mockResolvedValueOnce(response({ status: 'loaded' }))
      .mockResolvedValueOnce(response({ ...health, loaded: true }))
    expect(await recoverOwnedStrata(model, port)).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher).toHaveBeenNthCalledWith(2, new URL('http://127.0.0.1:8123/v1/load'),
      expect.objectContaining({ method: 'POST', redirect: 'error', body: '{"model":"test"}' }))
  })

  it.each([{ busy: true }, { activity: { queued: 1 } }, { context: 4096 }, { started_by: 'foreign' }])(
    'does not touch an incompatible or occupied server: %j', async (patch) => {
      vi.mocked(callStrataTool).mockResolvedValue(status(patch))
      expect(await recoverOwnedStrata(model, port)).toBe(false)
      expect(fetcher).not.toHaveBeenCalled()
    },
  )

  it('does not trust a receipt for another engine process', async () => {
    vi.mocked(readFile).mockReset().mockResolvedValueOnce(JSON.stringify({ port, pid, model: 'test', ident: 'new' }))
      .mockResolvedValueOnce(JSON.stringify([model.id, 8192, port, pid, 'old', model.profileHash ?? null, model.vision ?? null]))
    expect(await recoverOwnedStrata(model, port)).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('returns failure without repeating load or changing engines when the native call refuses it', async () => {
    fetcher.mockResolvedValueOnce(response(health)).mockResolvedValueOnce(response({ status: 'busy' }, 409))
    expect(await recoverOwnedStrata(model, port)).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
