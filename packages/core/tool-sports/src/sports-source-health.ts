/**
 * Provider readiness is NOT the same as a successful live bookmaker quotation.
 * Never return secret values or promote a historical odds archive to a live feed.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { stat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { keylessEnabled } from './keyless-odds.ts'

function localDiagnosticText(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

/**
 * Rehydrate only locally verified, nonsecret paths from the managed install.
 *
 * @param env Environment whose explicitly configured values take precedence.
 * @returns A copy of the environment with any eligible managed paths filled in.
 */
export function hydrateSportsSources(env:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  const next={ ...env }
  const root=resolve(env.PHOENIX_SPORTS_SOURCE_HOME?.trim()||join(homedir(),'.phoenix','sports-sources'))
  try{
    const value=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8')) as {
      schema?:number
      paths?:{ executable?:string;history?:string }
      components?:Record<string,{ status?:string }>
    }
    if(value.schema!==3||!value.paths||!value.components)return next
    const inside=(path:string):boolean=>{
      const full=resolve(path),normalizedRoot=root.toLowerCase()
      return full.toLowerCase().startsWith(normalizedRoot+sep.toLowerCase())
    }
    const binary=value.paths.executable
    if(binary&&inside(binary)&&existsSync(binary)
      &&value.components['OddsHarvester + Playwright']?.status==='installed'){
      if(next.PHOENIX_SPORTS_ODDSHARVESTER_BIN===undefined)
        next.PHOENIX_SPORTS_ODDSHARVESTER_BIN=binary
      if(next.PHOENIX_SPORTS_KEYLESS_ODDS_ENABLED===undefined)
        next.PHOENIX_SPORTS_KEYLESS_ODDS_ENABLED='1'
    }
    const history=value.paths.history
    const historicSbr=value.components['SportsbookReview NFL/NBA/NHL/MLB archive']?.status==='installed'
      &&existsSync(join(history??'', 'sportsbookreview-nhl.json'))
    const historicMlb=value.components['MLB historic dataset and scraper sources']?.status==='installed'
      &&existsSync(join(history??'', 'mlb-odds.json'))
    if(history&&inside(history)&&(historicSbr||historicMlb)){
      if(next.PHOENIX_SPORTS_HISTORY_DIR===undefined)next.PHOENIX_SPORTS_HISTORY_DIR=history
    }
  }catch{/* installation not yet complete: old Phoenix runtime stays safe */}
  return next
}

/** Local manifest summary, including state, component results, and log location. */
export type ManagedSportsInstall = {
  configured:boolean
  updatedAt:string|null
  logPath:string
  components:Array<{ name:string;status:string;lastError:string|null }>
  state:'not-started'|'installing'|'partial'|'installed'|'failed'
  playwrightVerifiedAtInstall:boolean
}
/** Read install progress without executing a scraper, network requests or
 * exposing API credentials. The installer only marks Playwright installed
 * after verifying an actual Chromium executable.
 *
 * @param env Environment selecting the managed source directory.
 * @returns The local installation summary, or the not-started state when unavailable.
 */
export function managedSportsInstallStatus(env:NodeJS.ProcessEnv=process.env):ManagedSportsInstall {
  const root=resolve(env.PHOENIX_SPORTS_SOURCE_HOME?.trim()||
    join(homedir(),'.phoenix','sports-sources'))
  const blank:ManagedSportsInstall={ configured:false,updatedAt:null,
    logPath:join(root,'install.log'),components:[],state:'not-started',
    playwrightVerifiedAtInstall:false }
  try{
    const data=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8')) as {
      schema?:number
      updatedAt?:string
      components?:Record<string,{ status?:string;message?:unknown }>
    }
    if(data.schema!==3||!data.components)return blank
    const components=Object.entries(data.components).map(([name,row])=>({
      name,status:row.status??'unknown',lastError:row.status==='error'?
        localDiagnosticText(row.message,'Error sin detalle').slice(0,180):null,
    }))
    const statuses=components.map(x=>x.status)
    const state=components.length===0?'not-started':
      statuses.some(x=>x==='installing')?'installing':
        statuses.every(x=>x==='installed')?'installed':
          statuses.some(x=>x==='installed')?'partial':'failed'
    return{ configured:true,updatedAt:data.updatedAt??null,
      logPath:join(root,'install.log'),components,state,
      playwrightVerifiedAtInstall:components.some(x=>
        x.name==='OddsHarvester + Playwright'&&x.status==='installed') }
  }catch{return blank}
}
/** Outcome of requesting the managed launcher, not proof of live provider access. */
export type SportsRepairLaunch = {
  status:'started'|'running'|'installed'|'retry-cooldown'|'disabled'
    |'missing-installer'|'launch-error'|'error'
  logPath:string
  detail?:string
  error?:string
}
/**
 * A prepared runtime can omit development scripts. Check the original
 * install checkout before searching the runtime and finally cwd.
 *
 * @param env Environment supplying the default installation and runtime roots.
 * @param candidates Optional ordered roots to search instead of the defaults.
 * @param fileExists Predicate for checking a candidate script.
 * @returns The first matching root and script, or null when none is available.
 */
export function locateSportsAutoLauncher(
  env:NodeJS.ProcessEnv=process.env,
  candidates?:readonly string[],
  fileExists:(path:string)=>boolean=existsSync,
):{ root:string;script:string }|null{
  const roots=candidates??[
    env.PHOENIX_INSTALL_ROOT??'',env.PHOENIX_RUNTIME_ROOT??'',process.cwd(),
  ]
  for(const raw of roots){
    if(!raw)continue
    const root=resolve(raw),script=join(root,'scripts','phoenix-sports-source-auto.mjs')
    if(fileExists(script))return{ root,script }
  }
  return null
}
/**
 * A source-health request must not report "disabled" forever when the
 * supervisor did not install dependencies. Start the existing detached,
 * bounded installer; never download inside a model-facing tool call.
 *
 * @param env Environment used to check installation policy and resolve the launcher.
 * @param force Whether to pass the force flag to the launcher when enabled.
 * @returns The launcher outcome and local installer log path.
 */
export async function ensureSportsSourcesStarted(
  env:NodeJS.ProcessEnv=process.env,
  force=false,
):Promise<SportsRepairLaunch>{
  const current=managedSportsInstallStatus(env)
  if(env.PHOENIX_SPORTS_SOURCES_AUTO_INSTALL==='0'||env.CI==='true'
    ||env.NODE_ENV==='test')
    return{ status:'disabled',logPath:current.logPath }
  const candidate=locateSportsAutoLauncher(env)
  if(!candidate)return{ status:'missing-installer',logPath:current.logPath,
    detail:'El runtime no expone el script de instalación. Comprueba que PHOENIX_INSTALL_ROOT apunte al repositorio actualizado.' }
  try{
    const { stdout }=await run(process.execPath,[candidate.script,'--json',...(force?['--force']:[])],{
      cwd:candidate.root,
      env:{ ...process.env,...env,PHOENIX_INSTALL_ROOT:env.PHOENIX_INSTALL_ROOT??candidate.root },
      shell:false,windowsHide:true,timeout:8_000,maxBuffer:16_000,
    })
    const parsed=JSON.parse(stdout.trim()) as Pick<Partial<SportsRepairLaunch>,'status'> & { error?:unknown }
    const allowed=new Set(['started','running','installed','retry-cooldown',
      'disabled','missing-installer','launch-error'])
    if(!parsed.status||!allowed.has(parsed.status))throw Error('Estado del lanzador inválido')
    return{ status:parsed.status,
      logPath:current.logPath,
      ...(parsed.error?{ detail:localDiagnosticText(parsed.error,'Error sin detalle').slice(0,240) }:{}) }
  }catch(error){
    return{ status:'error',logPath:current.logPath,
      detail:String(error instanceof Error?error.message:error).slice(0,240) }
  }
}
const run = promisify(execFile)
/** Readiness classification and explanation for one configured or known provider. */
export type SportsSourceHealth = {
  provider:string
  purpose:'live-odds'|'historical-odds'|'event-data'
  status:'configured'|'disabled'|'missing-binary'|'missing-files'|'not-configured'|'installing'|'install-error'
  note:string
}
const exists = async(file:string):Promise<boolean>=>{
  try{return (await stat(file)).isFile()}catch{return false}
}
/**
 * Pure configuration truth + bounded local binary probe, no site requests.
 * Ready-to-run does not imply OddsPortal access or an active price.
 *
 * @param inputEnv Environment containing source configuration and optional overrides.
 * @param probe Bounded check of whether the selected local CLI can run.
 * @param fileExists Predicate for checking local binary and historical data files.
 * @returns Per-provider readiness rows; credentials and live quotes are not returned.
 */
export async function sportsSourcesHealth(
  inputEnv:NodeJS.ProcessEnv=process.env,
  probe:(bin:string)=>Promise<boolean>=async (bin)=>{
    try{await run(bin,['--help'],{ shell:false,windowsHide:true,timeout:6000,maxBuffer:256000 });return true}
    catch{return false}
  },
  fileExists:(file:string)=>Promise<boolean>=exists,
):Promise<SportsSourceHealth[]>{
  // Probe the exact CLI selected by the managed install, not an unrelated
  // PATH executable. Respect explicit operator overrides and opt-out flags.
  const env=hydrateSportsSources(inputEnv)
  const live:SportsSourceHealth[]=[]
  const managed=managedSportsInstallStatus(env)
  const oddsStep=managed.components.find(x=>x.name==='OddsHarvester + Playwright')
  const sbrStep=managed.components.find(x=>x.name.startsWith('SportsbookReview NFL'))
  const mlbStep=managed.components.find(x=>x.name.startsWith('MLB historic'))
  live.push({ provider:'ESPN Site/Core',purpose:'event-data',
    status:env.PHOENIX_SPORTS_ESPN_DISABLED==='1'?'disabled':'configured',
    note:'Marcadores y, solo si ESPN publica líneas recientes, cuotas; no es una casa de apuestas.' })
  if(keylessEnabled(env)){
    const bin=env.PHOENIX_SPORTS_ODDSHARVESTER_BIN?.trim()||'oddsharvester'
    const found=await probe(bin)
    const pathExists=isAbsolute(bin)&&await fileExists(bin)
    const declaredInstalled=oddsStep?.status==='installed'
    const configuredVia=env.PHOENIX_SPORTS_ODDSHARVESTER_BIN?.trim()?
      'ruta explícita/manifest':'PATH del host'
    live.push({ provider:'jordantete/OddsHarvester',purpose:'live-odds',
      status:found?'configured':(pathExists||declaredInstalled?'install-error':'missing-binary'),
      note:found?'CLI --help válido por '+configuredVia+
        '; aun falta verificar precio y acceso a OddsPortal.':
        (pathExists||declaredInstalled?
          'El manifest o archivo indica instalado pero PHOENIX no puede ejecutar --help mediante '+configuredVia+
          '; revisar Python, permisos y Playwright sin reinstalar a ciegas.':
          'El ejecutable no es visible por '+configuredVia+
          '; comprobar PATH y ruta de instalación antes de reinstalar.') })
  }else live.push({ provider:'jordantete/OddsHarvester',purpose:'live-odds',
    status:oddsStep?.status==='installing'?'installing':
      oddsStep?.status==='error'?'install-error':'disabled',
    note:(oddsStep?.status==='error'?'Error del instalador: '+String(oddsStep.lastError)+'; ':
      oddsStep?.status==='installing'?'Instalación en curso; ':
        oddsStep?.status==='installed'?'CLI instalada; comprobación de acceso a OddsPortal pendiente; ':'')+
      'PHOENIX_SPORTS_KEYLESS_ODDS_ENABLED no está activado; NO se ejecutó scraping. '+
      'Comprueba sports_chat_sources_health e install.log.' })
  live.push({ provider:'The Odds API v4',purpose:'live-odds',
    status:env.THE_ODDS_API_KEY?.trim()?'configured':'not-configured',
    note:'La clave configurada no demuestra acceso, cuota vigente ni cobertura de ligas.' })
  live.push({ provider:'TheOddsAPI',purpose:'live-odds',
    status:env.THEODDSAPI_API_KEY?.trim()?'configured':'not-configured',
    note:'Proveedor opcional distinto de The Odds API v4; acceso y cuota por comprobar.' })
  live.push({ provider:'TheRundown',purpose:'live-odds',
    status:env.THERUNDOWN_API_KEY?.trim()?'configured':'not-configured',
    note:'Plan gratuito con clave; cuotas prepartido 5 minutos retrasadas, cupos por datapoints. La clave no prueba disponibilidad.' })
  live.push({ provider:'SportsGameOdds',purpose:'live-odds',
    status:env.SPORTSGAMEODDS_API_KEY?.trim()?'configured':'not-configured',
    note:'Plan Amateur gratuito con clave y limites; la autentificacion debe probarse por liga.' })
  live.push({ provider:'Bet Better Open Model',purpose:'event-data',
    status:'configured',
    note:'JSON publico de pronosticos CC BY 4.0. SOLO probabilidades estimadas y fairOdds; NO precios de casas.' })
  const folder=env.PHOENIX_SPORTS_HISTORY_DIR?.trim()??''
  const configured=folder!==''&&isAbsolute(folder)
  const sbr=configured?await Promise.all(['nba','nfl','nhl','mlb'].map(
    sport=>fileExists(join(folder,'sportsbookreview-'+sport+'.json')))):[]
  const mlb=configured&&await fileExists(join(folder,'mlb-odds.json'))
  live.push({ provider:'flancast90/sportsbookreview-scraper',purpose:'historical-odds',
    status:!configured?(sbrStep?.status==='installing'?'installing':
      sbrStep?.status==='error'?'install-error':'not-configured'):
      sbr.every(Boolean)?'configured':'missing-files',
    note:!configured?'PHOENIX_SPORTS_HISTORY_DIR sin ruta absoluta; el motor no descargó su histórico.':
      'Archivos presentes: '+String(sbr.filter(Boolean).length)+'/4; solo históricos, no cotizaciones actuales.' })
  live.push({ provider:'ArnavSaraogi/mlb-odds-scraper',purpose:'historical-odds',
    status:!configured?(mlbStep?.status==='installing'?'installing':
      mlbStep?.status==='error'?'install-error':'not-configured'):
      mlb?'configured':'missing-files',
    note:!configured?'PHOENIX_SPORTS_HISTORY_DIR sin ruta absoluta; el motor no descargó su histórico.':
      mlb?'Archivo histórico MLB encontrado; contenido y actualidad no verificados.':
        'Falta mlb-odds.json; no hay histórico MLB importado.' })
  return live
}
