import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

export function configuredFluxRoot(): string | undefined {
  if (process.platform !== 'win32') return undefined
  try {
    const root = readFileSync(join(resolvePhoenixHome(), 'flux-gpu-root.txt'), 'utf8').trim()
    return isAbsolute(root) ? root : undefined
  } catch { return undefined }
}

/** Report the actual owner-selected GPU profile, never infer it from file presence. */
export function configuredFluxModel(): string {
  const root = configuredFluxRoot()
  if (root === undefined) return 'FLUX (no configurado)'
  let profile: string
  try { profile = readFileSync(join(root, 'flux-profile.txt'), 'utf8').trim() }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    profile = 'flux2-klein-4b'
  }
  return profile === 'flux3-klein-int8' ? 'FLUX.3 Image Klein 5.6B INT8'
    : profile === 'flux2-klein-4b' ? 'FLUX.2 Klein 4B FP8' : 'FLUX (perfil no reconocido)'
}

/** Independent, owner-local experimental portrait lane; never changes the image default. */
export function configuredFluxCinemaReferenceRoot():string|undefined{
  if(process.platform!=='win32')return undefined
  try{
    const root=readFileSync(join(resolvePhoenixHome(),'flux-cinema-reference-root.txt'),'utf8').trim()
    return isAbsolute(root)&&/^[a-z]:[\\/]/iu.test(root)?root:undefined
  }catch{return undefined}
}
/** Explicit owner choice, not merely presence of an experimental FLUX install. */
export function fluxImagePreferred():boolean{
  if(process.platform!=='win32')return false
  try{return readFileSync(join(resolvePhoenixHome(),'image-backend-preference.txt'),'utf8').trim()==='flux'}
  catch{return false}
}
export interface FluxImageInput {
  prompt: string
  width: number
  height: number
  seed: number
  reference?: Blob
  secondaryReference?: Blob
}

interface FluxWorker {
  verifyFluxInstall(root: string): Promise<{ profile: string }>
  preflightFluxGpuRequest(root: string, args: FluxImageInput, signal: AbortSignal): Promise<{ profile: string }>
  runFluxGpu(root: string, args: FluxImageInput, signal: AbortSignal, followup?: undefined, expectedProfile?: string): Promise<Buffer>
}

export async function loadFluxWorker(): Promise<FluxWorker> {
  const url = new URL('../../../../scripts/phoenix-flux-runtime.mjs', import.meta.url)
  return await import(url.href) as FluxWorker
}
