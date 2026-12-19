import { describe, expect, it, vi } from 'vitest'
import { admitMediaInstall, canAutoRepairMedia } from '../src/local-media-job.ts'
import { localMediaJobState, setupMissingMediaForVideo } from '../src/local-media-job.ts'

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) =>
      String(args[0]).endsWith('local-media-consent.json')
        ? '{"schema":1,"terms":"media-2026-12-18","territory":"DO"}'
        : fs.readFileSync(...args),
  }
})
vi.mock('../src/local-h3-video.js', () => ({ localH3Configured: () => false }))
vi.mock('../src/qwen-image-trial.js', () => ({
  configuredQwenTrialRoot: () => undefined,
  qwenImageTrialStatus: () => 'no_configurado',
}))
vi.mock('../src/local-media-install.js', () => ({ configuredLocalMedia: () => undefined }))

describe('on-demand MiniMax H3 installation', () => {
  const agree = { acceptTerms: true }
  it('requires both the deployment territory and the owner consent', () => {
    expect(admitMediaInstall('win32','DO',agree)).toBe(true)
    expect(admitMediaInstall('linux','DO',agree)).toBe(false)
    expect(admitMediaInstall('win32',undefined,agree)).toBe(false)
    expect(admitMediaInstall('win32','DO',{ acceptTerms:false })).toBe(false)
    expect(admitMediaInstall('win32','DO',{ acceptTerms:true, command:'anything' })).toBe(false)
  })
  it('blocks the excluded territories and unknown region strings', () => {
    for(const region of ['US','GB','KR','FR','DE','PT','XX','Dominican Republic']) {
      expect(admitMediaInstall('win32',region,agree)).toBe(false)
    }
  })
})
it('repairs missing files only with current saved consent for this deployment', () => {
  const saved = { schema: 1, terms: 'media-2026-12-18', territory: 'DO' }
  expect(canAutoRepairMedia('win32', 'DO', saved)).toBe(true)
  expect(canAutoRepairMedia('win32', 'DO', undefined)).toBe(false)
  expect(canAutoRepairMedia('win32', 'US', { ...saved, territory: 'US' })).toBe(false)
  expect(canAutoRepairMedia('win32', 'DO', { ...saved, terms: 'obsolete' })).toBe(false)
  expect(canAutoRepairMedia('win32', 'CA', saved)).toBe(false)
})


it('resumes after an interrupted installer on the next video request, without restarting', async () => {
  const testSystemRoot = process.platform === 'win32' ? 'C:/Windows' : '/windows'
  const { EventEmitter } = await import('node:events')
  const jobs = [new EventEmitter(), new EventEmitter()] as const
  const { spawn } = await import('node:child_process')
  const spawnMock = vi.mocked(spawn)
  const typeJob = (job: (typeof jobs)[number]) => job as ReturnType<typeof spawn>
  spawnMock.mockReturnValueOnce(typeJob(jobs[0])).mockReturnValueOnce(typeJob(jobs[1]))
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }) as NodeJS.Process)
  vi.stubEnv('SystemRoot', testSystemRoot)
  vi.stubEnv('PHOENIX_MEDIA_INSTALL_COUNTRY', 'DO')
  try {
    expect(setupMissingMediaForVideo().phase).toBe('running')
    jobs[0].emit('close', 1)
    expect(localMediaJobState().phase).toBe('error')
    expect(setupMissingMediaForVideo().phase).toBe('running')
    expect(setupMissingMediaForVideo().phase).toBe('running')
    expect(spawnMock).toHaveBeenCalledTimes(2)
    jobs[1].emit('close', 1)
    vi.stubEnv('PHOENIX_MEDIA_INSTALL_COUNTRY', 'US')
    expect(setupMissingMediaForVideo().phase).toBe('error')
    expect(spawnMock).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})
