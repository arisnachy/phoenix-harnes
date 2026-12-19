import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { detectInstalledFishVoice } from '../src/fish.ts'

describe('Private Fish opt-in', () => {
  it('does not register Fish on other operating systems', () => {
    expect(detectInstalledFishVoice({ platform: 'linux', exists: () => true })).toBeUndefined()
  })

  it('does not register with a missing profile or a missing daemon', () => {
    expect(detectInstalledFishVoice({ platform: 'win32', home: 'test-home', exists: () => false })).toBeUndefined()
    expect(detectInstalledFishVoice({ platform: 'win32', home: 'test-home',
      exists: file => file.endsWith('fish-s2-local.json') })).toBeUndefined()
  })

  it('starts only the packaged daemon, not a profile-controlled command', () => {
    const home = 'test-home'
    const route = detectInstalledFishVoice({ platform: 'win32', home, exists: () => true })
    expect(route).toEqual({ command: process.execPath, args: [
      expect.stringMatching(/runtime[\\/]fish-s2-daemon\.mjs$/u),
      join(home, 'fish-s2-local.json'),
    ] })
  })
})
