import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolvePhoenixHome } from './local-model/node-runtime.js'
import { configuredLocalMedia } from './local-media-install.js'
import { configuredRef2vaRoot } from './local-h3-ref2va.js'
import { localH3Configured } from './local-h3-video.js'
import { configuredQwenTrialRoot, qwenImageTrialStatus } from './qwen-image-trial.js'

import type { LocalMediaJobState } from './types.js'

const terms = 'media-2026-12-18'
function consentPath(): string {
  return join(resolvePhoenixHome(), 'local-media-consent.json')
}
/** Check whether saved consent authorizes a new setup attempt in this deployment.
 * @param platform - Runtime operating system.
 * @param territory - Trusted deployment territory.
 * @param input - Persisted consent record to validate.
 * @returns Whether the record authorizes automatic setup here.
 */
export function canAutoRepairMedia(platform: string, territory: string | undefined, input: unknown): boolean {
  if (!supported(platform,territory) || typeof input !== 'object' || input === null) return false
  const record = input as { schema?: unknown; terms?: unknown; territory?: unknown }
  return record.schema === 1 && record.terms === terms && record.territory === territory
}
function existingConsent(): unknown {
  try { return JSON.parse(readFileSync(consentPath(),'utf8')) as unknown } catch { return undefined }
}
function rememberConsent(territory: string): void {
  mkdirSync(resolvePhoenixHome(),{ recursive:true })
  const temporary = consentPath() + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary,JSON.stringify({ schema:1,terms,territory }),{ flag:'wx' })
    renameSync(temporary,consentPath())
  } finally { rmSync(temporary,{ force:true }) }
}

const totalBytes = 57_050_722_150
const excluded = new Set('US GB UK KR AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '))
const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
function supported(platform: string, territory?: string): boolean {
  return platform === 'win32' && territory !== undefined && /^[A-Z]{2}$/u.test(territory)
    && !excluded.has(territory) && !['XX','ZZ','EU','UN','QO','XA','XB'].includes(territory)
    && regions.of(territory) !== undefined
}
export function admitMediaInstall(platform: string, territory: string | undefined, input: unknown): boolean {
  return supported(platform,territory) && typeof input === 'object' && input !== null
    && Object.keys(input).length === 1 && (input as { acceptTerms?: unknown }).acceptTerms === true
}

const installer = fileURLToPath(new URL('../../../../scripts/phoenix-media-install.ps1', import.meta.url))
let running: ReturnType<typeof spawn> | undefined
let failed = false
/** Check whether the video route can reuse a configured local installation.
 * @returns Whether both the video backend and its Qwen image generator are present.
 */
export function localVideoMediaReady(): boolean {
  return (configuredRef2vaRoot() !== undefined || localH3Configured()) && qwenImageTrialStatus() === 'archivos_presentes'
}
export function localMediaJobState(): LocalMediaJobState {
  const phase = running !== undefined ? 'running' : localVideoMediaReady() ? 'ready' : failed ? 'error'
    : supported(process.platform,process.env.PHOENIX_MEDIA_INSTALL_COUNTRY) && existsSync(installer)
      ? 'missing' : 'unavailable'
  return { phase, downloadBytes: totalBytes }
}
export function startLocalMediaJob(input: unknown): LocalMediaJobState {
  if (!admitMediaInstall(process.platform, process.env.PHOENIX_MEDIA_INSTALL_COUNTRY, input)) {
    throw new Error('La instalación requiere una región habilitada y aceptación de las licencias.')
  }
  const territory = process.env.PHOENIX_MEDIA_INSTALL_COUNTRY
  if (territory === undefined) throw new Error('Falta la región del despliegue.')
  if (!canAutoRepairMedia(process.platform,territory,existingConsent())) rememberConsent(territory)
  return launchMediaJob()
}
/** Start or resume media setup after an explicit video request, when consent permits.
 * @returns Current installer state, which can already be running.
 */
export function setupMissingMediaForVideo(): LocalMediaJobState {
  const state = localMediaJobState()
  if ((state.phase !== 'missing' && state.phase !== 'error') || !existsSync(installer)) return state
  const territory = process.env.PHOENIX_MEDIA_INSTALL_COUNTRY
  if (!canAutoRepairMedia(process.platform,territory,existingConsent())) return state
  return launchMediaJob()
}
function launchMediaJob(): LocalMediaJobState {
  if (running !== undefined || localVideoMediaReady()) return localMediaJobState()
  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !isAbsolute(systemRoot) || !existsSync(installer)) throw new Error('No se encontró el instalador local.')
  const shell = join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const existing = configuredLocalMedia(true)
  const qwen = configuredQwenTrialRoot(true)
  failed = false
  const child = spawn(shell, [
    '-NoLogo','-NoProfile','-NonInteractive','-File',installer,'-ConfirmModelTerms',
    ...(qwen ? ['-ReuseQwenRoot',qwen] : []),
    ...(existing?.h3Root ? ['-ReuseH3Root',existing.h3Root] : []),
  ], { windowsHide: true, shell: false, stdio: 'ignore' })
  running = child
  child.once('error', () => { failed = true })
  child.once('close', (code) => {
    if (running === child) running = undefined
    failed = code !== 0 || !localVideoMediaReady()
  })
  return localMediaJobState()
}
