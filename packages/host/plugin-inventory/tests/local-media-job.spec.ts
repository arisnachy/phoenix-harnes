import { describe, expect, it } from 'vitest'
import { admitMediaInstall, canAutoRepairMedia } from '../src/local-media-job.ts'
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
