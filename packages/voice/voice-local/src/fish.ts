import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

interface FishDiscoveryOptions {
  readonly platform?: NodeJS.Platform
  readonly home?: string
  readonly exists?: (path: string) => boolean
}

/**
 * Discover an opted-in local Fish profile, without starting the engine.
 * @param options - Optional platform, profile directory and file presence overrides.
 * @returns The local Node daemon invocation, or undefined when not installed.
 */
export function detectInstalledFishVoice(options: FishDiscoveryOptions = {}): { command: string; args: string[] } | undefined {
  if ((options.platform ?? process.platform) !== 'win32') return undefined
  const home = options.home ?? (process.env['PHOENIX_HOME']?.trim() || join(homedir(), '.phoenix'))
  const exists = options.exists ?? existsSync
  const profile = join(home, 'fish-s2-local.json')
  const daemon = fileURLToPath(new URL('../runtime/fish-s2-daemon.mjs', import.meta.url))
  if (!exists(profile) || !exists(daemon)) return undefined
  return { command: process.execPath, args: [daemon, profile] }
}
