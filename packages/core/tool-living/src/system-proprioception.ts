/**
 * PHOENIX / Living OS: privacy-minimized self-observation of the current Host.
 *
 * No arbitrary shell commands, app launching, installed-package dumps, network,
 * credentials, user paths, device serials, computer names or patient information.
 * "Detected" is NOT "authorized" and never grants tool execution.
 */
import { cpus, totalmem, freemem, arch as osArch, release as osRelease, platform as osPlatform } from 'node:os'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { join } from 'node:path'
import type { EnvironmentObservation } from '@phoenix-ai/dsh-tools'

const PROGRAMS = [
  'git','node','pnpm','python','py','ollama','winget','wsl','docker',
  'code','blender','ffmpeg','pwsh','powershell','dotnet','curl','kubectl','winapp','odr','whisper-cli','tesseract','foundry',
] as const
const GUI_APPS = [
  { id:'vscode', pattern:'Visual Studio Code' },
  { id:'blender', pattern:'Blender' },
  { id:'excel', pattern:'Excel' },
  { id:'word', pattern:'Word' },
  { id:'powerpoint', pattern:'PowerPoint' },
  { id:'powerbi', pattern:'Power BI' },
  { id:'docker-desktop', pattern:'Docker Desktop' },
  { id:'windows-terminal', pattern:'Windows Terminal' },
  { id:'chrome', pattern:'Google Chrome' },
  { id:'edge', pattern:'Microsoft Edge' },
  { id:'firefox', pattern:'Firefox' },
  { id:'copilot', pattern:'Copilot' },
] as const

// The PowerShell code is a constant shipped with PHOENIX, never model-authored.
const POWERSHELL_PROBE = `
$ErrorActionPreference = 'SilentlyContinue'
$commands = @('git','node','pnpm','python','py','ollama','winget','wsl','docker','code','blender','ffmpeg','pwsh','powershell','dotnet','curl','kubectl','winapp','odr','whisper-cli','tesseract','foundry')
$found = @{}
foreach ($command in $commands) {
  $found[$command] = [bool](Get-Command -Name $command -ErrorAction SilentlyContinue)
}
$system = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
$os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue
$enclosure = Get-CimInstance -ClassName Win32_SystemEnclosure -ErrorAction SilentlyContinue
$video = @(Get-CimInstance -ClassName Win32_VideoController -ErrorAction SilentlyContinue |
  ForEach-Object { [string]$_.Name } | Where-Object { $_ } | Select-Object -Unique -First 6)
$chassis = @($enclosure.ChassisTypes | ForEach-Object { [int]$_ })
$battery = [bool](@(Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue).Count -gt 0)
$available = @()
if (Get-Command -Name Get-StartApps -ErrorAction SilentlyContinue) {
  $available = @(Get-StartApps -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.Name })
}
$wanted = @{
  vscode = 'Visual Studio Code'; blender = 'Blender'; excel = 'Excel';
  word = 'Word'; powerpoint = 'PowerPoint'; powerbi = 'Power BI';
  'docker-desktop' = 'Docker Desktop'; 'windows-terminal' = 'Windows Terminal';
  chrome = 'Google Chrome'; edge = 'Microsoft Edge'; firefox = 'Firefox'; copilot = 'Copilot'
}
$apps = @{}
foreach ($key in $wanted.Keys) {
  $needle = [string]$wanted[$key]
  $apps[$key] = [bool](@($available | Where-Object {
    $_.IndexOf($needle,[System.StringComparison]::OrdinalIgnoreCase) -ge 0
  }).Count -gt 0)
}
$native = @{}
try {
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  $native['uia'] = $null -ne [System.Windows.Automation.AutomationElement]::RootElement
} catch { $native['uia'] = $null }
try {
  $api = [Windows.Foundation.Metadata.ApiInformation,Windows.Foundation,ContentType=WindowsRuntime]
  $native['app-actions'] = $api::IsTypePresent('Windows.AI.Actions.Hosting.ActionCatalog')
  $native['windows-ocr'] = $api::IsTypePresent('Windows.Media.Ocr.OcrEngine')
  $native['windows-ml'] = $api::IsTypePresent('Windows.AI.MachineLearning.LearningModel')
} catch { }
@{
  native = $native
  osCaption = [string]$os.Caption
  build = [string]$os.BuildNumber
  systemType = [int]$system.PCSystemType
  chassis = $chassis
  batteryPresent = $battery
  memoryBytes = [string]$system.TotalPhysicalMemory
  gpuNames = $video
  commands = $found
  apps = $apps
} | ConvertTo-Json -Depth 5 -Compress
`

export type ToolState = 'detected' | 'not-detected' | 'not-checked'
const NATIVE_WINDOWS = ['uia','app-actions','windows-ocr','windows-ml'] as const

export type PermissionState = 'requires-tool-authorization'
export interface LocalCapability {
  readonly id: string
  readonly command: ToolState
  readonly launchPermission: PermissionState
}
export interface SystemSelfSnapshot {
  readonly schema: 'phoenix.system-self.v1'
  readonly source: 'current-host'
  readonly probe: 'completed' | 'unavailable'
  readonly reason: string | null
  readonly os: {
    readonly platform: string
    readonly arch: string
    readonly release: string
    readonly caption: string | null
    readonly windowsBuild: number | null
  }
  readonly formFactor: 'desktop'|'laptop'|'tablet'|'other'|'unknown'
  readonly hardware: { readonly cpuModel: string | null; readonly logicalCores: number; readonly ramGiB: number; readonly freeRamGiB: number; readonly gpuNames: readonly string[]; readonly gpuInference: 'not-verified' }
  readonly host: { readonly nodeVersion: string; readonly processAlive: true; readonly hostHealth: 'self-report-only' }
  readonly commands: readonly LocalCapability[]
  readonly guiApps: readonly { readonly id: string; readonly detection: ToolState; readonly launchPermission: PermissionState }[]
  readonly windowsNative: {
    readonly policy: 'local-only-no-billing'
    readonly apiPresence: readonly { readonly id: string; readonly state: ToolState }[]
    readonly agentLaunchers: 'package-identity-and-registration-unverified'
    readonly copilot: 'manual-only-no-automated-consumer-access'
    readonly execution: 'not-granted-by-inventory'
  }
  readonly permissions: { readonly commandExecution: 'not-granted-by-inventory'; readonly clinicalAccess: 'not-granted-by-inventory'; readonly remoteAPIs: 'not-granted-by-inventory' }
  readonly limitations: readonly string[]
}

type ExecResult = { status: number | null; stdout?: string | Buffer; error?: unknown }
type ProbeRunner = (command: string, args: readonly string[], options: Record<string,unknown>) => ExecResult
type RawProbe = {
  osCaption?: unknown
  build?: unknown
  systemType?: unknown
  chassis?: unknown
  batteryPresent?: unknown
  memoryBytes?: unknown
  gpuNames?: unknown
  commands?: unknown
  apps?: unknown
  native?: unknown
}
const safeName = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0
    ? v.replace(/[\u0000-\u001f\u007f]/gu,'').trim().slice(0,90) || null : null
const isRecord = (x: unknown): x is Record<string,unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x)
const boundedInt = (value: unknown): number | null => {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 && n < 10000000 ? n : null
}
function formFactor(raw: RawProbe): SystemSelfSnapshot['formFactor'] {
  const chassis = Array.isArray(raw.chassis) ? raw.chassis.map(Number).filter(Number.isFinite) : []
  if (chassis.some(x => [8,9,10,11,12,14,18,21,30,31,32].includes(x)) || raw.batteryPresent === true) return 'laptop'
  if (chassis.some(x => [13,17,23,24,29].includes(x))) return 'desktop'
  if (chassis.some(x => [1,2,3,4,5,6,7,15,16,19,20].includes(x))) return 'other'
  if (raw.systemType === 2) return 'laptop'
  if (raw.systemType === 1 || raw.systemType === 3) return 'desktop'
  return 'unknown'
}
export function inspectSystemEnvironment(options: {
  readonly platform?: string
  readonly arch?: string
  readonly release?: string
  readonly nodeVersion?: string
  readonly cpus?: readonly { readonly model: string }[]
  readonly totalMemory?: number
  readonly freeMemory?: number
  readonly runner?: ProbeRunner
} = {}): SystemSelfSnapshot {
  const platform = options.platform ?? osPlatform()
  const cpu = (options.cpus ?? cpus())[0]?.model
  const giB = (v: number) => Number.isFinite(v) && v >= 0
    ? Math.round(v / 1073741824 * 10) / 10 : 0
  let raw: RawProbe = {}
  let reason: string | null = platform === 'win32' ? null : 'platform-specific-probe-unavailable'
  if (platform === 'win32') {
    try {
      const run: ProbeRunner = options.runner ?? ((command,args) => spawnSync(command,[...args],{
        encoding:'utf8',windowsHide:true,timeout:9000,maxBuffer:262144,
        stdio:['ignore','pipe','ignore'],
      }))
      const result = run('powershell.exe',[
        '-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',
        Buffer.from(POWERSHELL_PROBE,'utf16le').toString('base64'),
      ],{
        encoding:'utf8',windowsHide:true,timeout:9000,maxBuffer:262144,
        stdio:['ignore','pipe','ignore'],
      })
      if (result.error || result.status !== 0 || typeof result.stdout !== 'string' || result.stdout.length > 262144) {
        reason = 'probe-unavailable'
      } else {
        const parsed: unknown = JSON.parse(result.stdout.trim().replace(/^\uFEFF/u,''))
        if (isRecord(parsed)) raw = parsed
        else reason = 'invalid-probe'
      }
    } catch { reason = 'probe-unavailable' }
  }
  const build = boundedInt(raw.build)
  const commands = isRecord(raw.commands) ? raw.commands : {}
  const apps = isRecord(raw.apps) ? raw.apps : {}
  const native = isRecord(raw.native) ? raw.native : {}
  const measuredMemory = Number(raw.memoryBytes)
  const gpuNames = Array.isArray(raw.gpuNames) ? raw.gpuNames.map(safeName)
    .filter((x):x is string => x !== null).slice(0,6) : []
  return {
    schema:'phoenix.system-self.v1', source:'current-host',
    probe:reason === null ? 'completed' : 'unavailable',reason,
    os:{
      platform,arch:options.arch ?? osArch(),release:(options.release ?? osRelease()).slice(0,60),
      caption:safeName(raw.osCaption), windowsBuild:build,
    },
    formFactor:reason === null ? formFactor(raw) : 'unknown',
    hardware:{
      cpuModel:safeName(cpu),
      logicalCores:Math.min(256,Math.max(0,(options.cpus ?? cpus()).length)),
      ramGiB:giB(Number.isFinite(measuredMemory) && measuredMemory > 0 ? measuredMemory : options.totalMemory ?? totalmem()),
      freeRamGiB:giB(options.freeMemory ?? freemem()),
      gpuNames, gpuInference:'not-verified',
    },
    host:{
      nodeVersion:options.nodeVersion ?? process.versions.node,
      processAlive:true,hostHealth:'self-report-only',
    },
    commands:PROGRAMS.map(id => ({
      id,command:reason !== null ? 'not-checked' : commands[id] === true ? 'detected' : 'not-detected',
      launchPermission:'requires-tool-authorization',
    })),
    guiApps:GUI_APPS.map(({ id }) => ({
      id,detection:reason !== null ? 'not-checked' : apps[id] === true ? 'detected' : 'not-detected',
      launchPermission:'requires-tool-authorization',
    })),
    windowsNative:{
      policy:'local-only-no-billing',
      apiPresence:NATIVE_WINDOWS.map(id=>({
        id,state:reason!==null ? 'not-checked' : native[id]===true ? 'detected' : native[id]===false ? 'not-detected' : 'not-checked',
      })),
      agentLaunchers:'package-identity-and-registration-unverified',
      copilot:'manual-only-no-automated-consumer-access',
      execution:'not-granted-by-inventory',
    },
    permissions:{
      commandExecution:'not-granted-by-inventory',
      clinicalAccess:'not-granted-by-inventory',
      remoteAPIs:'not-granted-by-inventory',
    },
    limitations:[
      'Command presence is not application health or permission.',
      'Windows API presence is not a successful invocation; Agent Launchers requires package identity and registration.',
      'Use existing authorized tools for local operations; never activate billing or automate personal Copilot.',
      'Start-menu detection is incomplete and does not prove program launchability.',
      'No credentials, device IDs, complete process lists or private documents were inspected.',
      'Use the supervised Host and existing authorized tools before taking any action.',
    ],
  }
}

/**
 * On-demand search for a USER-SPECIFIED application name in Windows StartApps.
 * Never enumerate the full installed-program catalog, paths, AppIDs or processes
 * in a model context. Presence is NOT permission or launch readiness.
 * @param query User-specified name, 2–48 characters, using letters, digits, spaces, periods, underscores, or hyphens.
 * @param options Optional platform and process runner overrides.
 * @returns Matching display names or a status explaining why the lookup returned none.
 */
export function searchLocalApps(query:string, options:{
  platform?: string
  runner?: ProbeRunner
} = {}):{
  schema: 'phoenix.app-discovery.v1'
  query: string
  status:'matches'|'no-match'|'unavailable'|'invalid-query'
  names: readonly string[]
  authorized: false
} {
  if(typeof query!=='string'||!/^[\p{L}\p{N} ._-]{2,48}$/u.test(query)||query.trim()!==query) {
    return { schema:'phoenix.app-discovery.v1',query:'',status:'invalid-query',names:[],authorized:false }
  }
  if((options.platform??osPlatform())!=='win32') {
    return { schema:'phoenix.app-discovery.v1',query,status:'unavailable',names:[],authorized:false }
  }
  // No shell interpolation: the user query enters PowerShell only as UTF-8
  // base64 data inside a fixed, bounded script and never becomes code.
  const encoded=Buffer.from(query,'utf8').toString('base64')
  const ps=`$ErrorActionPreference='SilentlyContinue'
$term=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))
$found=@(Get-StartApps -ErrorAction SilentlyContinue |
  Where-Object { $_.Name.IndexOf($term,[System.StringComparison]::OrdinalIgnoreCase) -ge 0 } |
  Select-Object -First 16 -ExpandProperty Name)
@{matches=$found} | ConvertTo-Json -Depth 3 -Compress`
  try {
    const run:ProbeRunner=options.runner??((cmd,args)=>spawnSync(cmd,[...args],{
      encoding:'utf8',windowsHide:true,timeout:6000,maxBuffer:16384,
      stdio:['ignore','pipe','ignore'],
    }))
    const output=run('powershell.exe',[
      '-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',
      Buffer.from(ps,'utf16le').toString('base64'),
    ],{ encoding:'utf8',windowsHide:true,timeout:6000,maxBuffer:16384 })
    if(output.error||output.status!==0||typeof output.stdout!=='string'||output.stdout.length>16384)
      throw Error('unavailable')
    const raw:unknown=JSON.parse(output.stdout)
    if(!isRecord(raw)||!Array.isArray(raw.matches))throw Error('invalid')
    const names=raw.matches.map(safeName).filter((x):x is string=>x!==null).slice(0,16)
    return { schema:'phoenix.app-discovery.v1',query,
      status:names.length?'matches':'no-match',names,authorized:false }
  } catch {
    return { schema:'phoenix.app-discovery.v1',query,status:'unavailable',names:[],authorized:false }
  }
}

/** Separate, bounded detailed compatibility inventory; never run on routine turns. */
const HARDWARE_TTL_MS = 30000
const HARDWARE_PROBE = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Read-Inventory($Class, $Fields) {
  try { return @(Get-CimInstance -ClassName $Class -Property $Fields -ErrorAction Stop | Select-Object -Property $Fields) }
  catch { return $null }
}
@{
  system = @(Read-Inventory 'Win32_ComputerSystem' @('Manufacturer','Model')) | Select-Object -First 1
  board = @(Read-Inventory 'Win32_BaseBoard' @('Manufacturer','Product','Version')) | Select-Object -First 1
  bios = @(Read-Inventory 'Win32_BIOS' @('SMBIOSBIOSVersion')) | Select-Object -First 1
  arrays = Read-Inventory 'Win32_PhysicalMemoryArray' @('Use','MemoryDevices','MaxCapacityEx')
  modules = Read-Inventory 'Win32_PhysicalMemory' @('Capacity','Manufacturer','PartNumber','DeviceLocator','SMBIOSMemoryType','FormFactor','Speed','ConfiguredClockSpeed')
} | ConvertTo-Json -Depth 5 -Compress
`
const positiveInteger = (v: unknown): number | null => {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^[1-9][0-9]*$/u.test(v))) return null
  const n = Number(v)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}
const field = (raw: unknown, name: string): unknown => isRecord(raw) ? raw[name] : undefined
const entries = (raw: unknown): readonly Record<string,unknown>[] | null => {
  if (Array.isArray(raw)) return raw.length <= 128 && raw.every(isRecord) ? raw : null
  return isRecord(raw) ? [raw] : null
}
const memoryType = (value: unknown): string | null => ({
  18:'DDR',19:'DDR2',20:'DDR2 FB-DIMM',24:'DDR3',26:'DDR4',27:'LPDDR',28:'LPDDR2',29:'LPDDR3',30:'LPDDR4',34:'DDR5',35:'LPDDR5',
} as Record<number,string>)[positiveInteger(value) ?? -1] ?? null
const memoryForm = (value: unknown): string | null => ({
  8:'DIMM',12:'SO-DIMM',13:'SRIMM',14:'SMD',
} as Record<number,string>)[positiveInteger(value) ?? -1] ?? null
type HardwareModule = {
  capacityBytes: number | null
  manufacturer: string | null
  partNumber: string | null
  locator: string | null
  type: string | null
  formFactor: string | null
  reportedSpeed: number | null
  configuredClockSpeedMHz: number | null
  channel: null
}
type HardwareProfileData = {
  system: { manufacturer: string | null; model: string | null }
  board: { manufacturer: string | null; product: string | null; version: string | null }
  bios: { version: string | null }
  memory: {
    reportedSlots: number | null
    usedSlots: number | null
    availableSlots: number | null
    installedBytes: number | null
    firmwareMaxBytes: number | null
    oemMaxBytes: null
    modules: HardwareModule[]
  }
}
type HardwareObservation = EnvironmentObservation<HardwareProfileData> & {
  schema: 'phoenix.environment-observation.v1'
  scope: 'current-host'
  source: 'windows-cim' | 'unavailable'
  observedAt: number
  expiresAt: number
  authority: 'observed-read-only' | 'unknown'
  status: 'observed' | 'partial' | 'unknown'
  data: HardwareProfileData
  limitations: string[]
}
/**
 * Convert bounded CIM reports into a conservative current-Host observation.
 * @param raw - Untrusted decoded inventory payload; missing or invalid fields remain unknown.
 * @param observedAt - Wall-clock timestamp in milliseconds for the observation.
 * @returns Typed evidence, completeness status, expiration, and interpretation limitations.
 */
export function normalizeWindowsHardware(raw: unknown, observedAt: number): HardwareObservation {
  const system=field(raw,'system'), board=field(raw,'board'), bios=field(raw,'bios')
  const sourceArrays=entries(field(raw,'arrays'))
  // No array identities or module-to-array associations are collected. A single
  // unambiguous system-memory array is the only inventory we can certify.
  const arrays=sourceArrays?.length===1 && positiveInteger(sourceArrays[0]?.Use)===3 ? sourceArrays : null
  const sourceModules=entries(field(raw,'modules'))
  const modules=sourceModules?.map(item=>({
    capacityBytes:positiveInteger(item.Capacity), manufacturer:safeName(item.Manufacturer), partNumber:safeName(item.PartNumber),
    locator:safeName(item.DeviceLocator), type:memoryType(item.SMBIOSMemoryType), formFactor:memoryForm(item.FormFactor),
    reportedSpeed:positiveInteger(item.Speed), configuredClockSpeedMHz:positiveInteger(item.ConfiguredClockSpeed), channel:null,
  })) ?? []
  const sum = (values: readonly (number|null)[]): number | null => {
    if (!values.length || values.some(value=>value===null)) return null
    const total=values.reduce<number>((n,value)=>n+(value??0),0)
    return Number.isSafeInteger(total) ? total : null
  }
  const reportedSlots = arrays && sum(arrays.map(item=>positiveInteger(item.MemoryDevices)))
  const locators=modules.map(module=>module.locator?.normalize('NFKC').toLowerCase())
  const invalidLocator=new RegExp(String.raw`^(?:unknown|none|n\/?a|not (?:specified|available|provided)|`
    + String.raw`default(?: string)?|unspecified|0+|to be filled by o\.e\.m\.)$`, 'u')
  const unique=locators.every(locator=>locator!==undefined&&!invalidLocator.test(locator))
    &&new Set(locators).size===modules.length
  const capacityTotal=sum(modules.map(module=>module.capacityBytes))
  const complete=sourceModules!==null&&reportedSlots!==null&&modules.length>0&&modules.length<=reportedSlots
    &&unique&&capacityTotal!==null
  const usedSlots = complete ? modules.length : null
  const availableSlots=complete ? reportedSlots-modules.length : null
  // Win32_PhysicalMemoryArray MaxCapacityEx is KiB. Never read the legacy
  // MaxCapacity sentinel or guess its units. Firmware limits are not OEM certification.
  const maxKiB=arrays && sum(arrays.map((item)=>{
    const extended=positiveInteger(item.MaxCapacityEx)
    // Legacy MaxCapacity units vary by Windows/CIM revision; do not guess.
    return extended
  }))
  const firmwareMaxBytes=maxKiB!==null && Number.isSafeInteger(maxKiB*1024) ? maxKiB*1024 : null
  const data = {
    system:{ manufacturer:safeName(field(system,'Manufacturer')),model:safeName(field(system,'Model')) },
    board:{ manufacturer:safeName(field(board,'Manufacturer')),product:safeName(field(board,'Product')),
      version:safeName(field(board,'Version')) },
    bios:{ version:safeName(field(bios,'SMBIOSBIOSVersion')) },
    memory:{ reportedSlots,usedSlots,availableSlots,installedBytes:complete?capacityTotal:null,firmwareMaxBytes,oemMaxBytes:null,modules },
  }
  const measured=!!(data.system.model||data.board.product||data.bios.version||sourceArrays!==null||sourceModules!==null)
  return {
    schema:'phoenix.environment-observation.v1' as const,
    scope:'current-host' as const, source:measured?'windows-cim' as const:'unavailable' as const, observedAt, expiresAt:observedAt+HARDWARE_TTL_MS,
    authority:measured?'observed-read-only' as const:'unknown' as const,
    status:measured&&(data.system.model&&data.board.product&&data.bios.version&&complete)
      ?'observed' as const:measured?'partial' as const:'unknown' as const,
    data,
    limitations:[
      'Host observation, not the mobile client. No command, network or device authorization.',
      'Firmware slot/count/maximum reports may be incomplete; verify OEM manual for supported memory, rank/ECC, electrical compatibility and mixing.',
      'Unknown channel, OEM maximum or compatibility must not be inferred from slot labels.',
      'Win32_PhysicalMemory.Speed is the raw CIM-reported value (unit/meaning can be ambiguous); ConfiguredClockSpeed is documented in MHz. Do not infer exact DDR transfer rate or nominal rating.',
    ],
  }
}
type HardwareRunner=(command:string,args:readonly string[])=>Promise<string>
/** Cache only process-local observations; monotonic TTL and sticky wall rollback invalidation. */
export class HardwareObservationCache {
  private row: { observation:HardwareObservation; monotonicAt:number } | undefined
  /**
   * Store a process-local observation, discarding it when the monotonic timestamp is invalid.
   * @param observation - Normalized hardware observation to retain.
   * @param monotonicAt - Monotonic timestamp in milliseconds at admission.
   */
  set(observation:HardwareObservation,monotonicAt:number):void {
    this.row=Number.isFinite(monotonicAt)?{ observation,monotonicAt }:undefined
  }
  /**
   * Read a fresh observation and permanently discard invalid or expired evidence.
   * @param now - Current wall-clock timestamp in milliseconds.
   * @param monotonicNow - Current monotonic timestamp in milliseconds.
   * @returns A still-valid observation, or undefined after expiry, rollback, or absence.
   */
  get(now:number,monotonicNow:number):HardwareObservation|undefined {
    const row=this.row
    if(!row)return undefined
    if(!Number.isFinite(now)||!Number.isFinite(monotonicNow)||now<row.observation.observedAt
      ||now>=row.observation.expiresAt||monotonicNow<row.monotonicAt||monotonicNow-row.monotonicAt>=HARDWARE_TTL_MS){
      this.row=undefined
      return undefined
    }
    return row.observation
  }
}
const hardwareCache=new HardwareObservationCache()
let hardwarePending:Promise<HardwareObservation>|undefined
async function runHardwareProbe(command:string,args:readonly string[]):Promise<string> {
  const { execFile }=await import('node:child_process')
  return new Promise((resolve,reject)=>execFile(command,[...args],{
    encoding:'utf8',windowsHide:true,timeout:6000,maxBuffer:65536,
  },(error,stdout)=>{
    if(error){reject(error instanceof Error?error:new Error('Hardware inspection failed'));return}
    resolve(stdout)
  }))
}
/**
 * Obtain a bounded, read-only Windows hardware observation under the caller's existing authority.
 * @param options - Optional platform, process runner, and clock overrides for isolated tests.
 * @returns Fresh or cached evidence, with unknown status when inspection is unavailable.
 */
export async function inspectHardwareEnvironment(options:{
  readonly platform?:string
  readonly run?:HardwareRunner
  readonly now?:()=>number
}={}):Promise<HardwareObservation> {
  const now=options.now??Date.now
  const unknown=()=>normalizeWindowsHardware({},now())
  if ((options.platform??osPlatform())!=='win32') return unknown()
  const custom=!!(options.run||options.now||options.platform)
  const cached=custom?undefined:hardwareCache.get(now(),performance.now())
  if(cached)return cached
  if(!custom && hardwarePending) return hardwarePending
  const observe=async()=>{
    try {
      const executable=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
      const output=await (options.run??runHardwareProbe)(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(HARDWARE_PROBE,'utf16le').toString('base64')])
      return output.length<=65536?normalizeWindowsHardware(JSON.parse(output.trim().replace(/^\uFEFF/u,'')),now()):unknown()
    } catch{return unknown()}
  }
  if(custom)return observe()
  hardwarePending=observe().then((result)=>{hardwareCache.set(result,performance.now());return result})
    .finally(()=>{hardwarePending=undefined})
  return hardwarePending
}
