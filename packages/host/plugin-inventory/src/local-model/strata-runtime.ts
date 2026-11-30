/** Exact Strata artifacts; never infer identity from Ollama names or quantization. */
import { freemem } from 'node:os'
import { callStrataTool, invalidateStrataLibrary } from './strata-library.ts'
import { discoverStrata, ensureStrataControl, holdStrataLifecycle, waitForStrataMaintenance } from './strata-manager.ts'
import type { LocalModelCatalogEntry } from './types.js'

type Row = Record<string, unknown>
type StrataEntry = Extract<LocalModelCatalogEntry, {backend:'strata'}>
const obj = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {}
const rows = (v: unknown): Row[] => Array.isArray(v) ? v.map(obj) : []
const idOk = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(v)
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const supported = (v: unknown): boolean => v === 'fits' || v === 'may run slower'

/** Both official catalog and actual installed configuration must agree. */
export function parseInstalledStrata(catalog: unknown, status: unknown): StrataEntry[] {
  const installed = rows(obj(obj(status).installed).models)
  const result: StrataEntry[] = []
  for (const family of rows(obj(catalog).families)) {
    for (const row of rows(family.sizes)) {
      if (!idOk(row.id) || row.installed !== true || !supported(row.on_this_pc)) continue
      const cfg = installed.find(x => x.model === row.id)
      if (!cfg || cfg.ready !== true || cfg.host !== '127.0.0.1' || cfg.api_key_set !== false
        || typeof cfg.model_name !== 'string' || !cfg.model_name || !positive(cfg.context) || cfg.context < 1024) continue
      const sizeBytes = positive(cfg.disk_bytes) ? cfg.disk_bytes : 0
      const estimatedRamBytes = typeof row.memory_gb === 'number' && Number.isFinite(row.memory_gb) && row.memory_gb > 0
        ? Math.round(row.memory_gb * 1e9) : 0
      result.push({ id: 'strata:' + row.id, backend:'strata', strataId:row.id, strataModelName:cfg.model_name,
        displayName: (typeof family.title === 'string' ? family.title : 'Strata') + ' · ' + String(row.model ?? row.id),
        sizeBytes, estimatedRamBytes, contextWindow:cfg.context,
        maxTokens:Math.min(4096, Math.floor(cfg.context / 4)), recommended:false })
    }
  }
  return result
}

let cache: {at:number; entries:StrataEntry[]} | undefined
let pending: Promise<StrataEntry[]> | undefined
/** No install side effects from the general model selector; a missing engine is harmless. */
export async function listInstalledStrataModels(fresh = false): Promise<StrataEntry[]> {
  try { discoverStrata() } catch { cache = undefined; return [] }
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.entries
  if (pending) return pending
  pending = (async () => {
    try {
      const catalog = await callStrataTool('strata_models', {})
      const status = await callStrataTool('strata_status', {hardware:false})
      const entries = parseInstalledStrata(catalog, status)
      cache = {at:Date.now(), entries}
      return entries
    } catch { cache = undefined; return [] }
  })().finally(() => { pending = undefined })
  return pending
}
export function strataHealthMatches(value: unknown, model: StrataEntry): boolean {
  const h = obj(value)
  return h.service === 'strata' && h.loaded === true && h.model === model.strataModelName
    && h.max_context === model.contextWindow && !h.api_key
}
export async function checkStrataHealth(baseUrl: string, model: StrataEntry): Promise<boolean> {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u.test(baseUrl)) return false
  try {
    const response = await fetch(new URL('/health', baseUrl), {signal:AbortSignal.timeout(3000), redirect:'error'})
    return response.ok && strataHealthMatches(await response.json(), model)
  } catch { return false }
}
/** Start only the exact locally prepared variant. Never claim a foreign server or force-stop a model. */
export async function startInstalledStrata(model: StrataEntry, port: number): Promise<{baseUrl:string;pid?:number;stop:()=>Promise<void>}> {
  await waitForStrataMaintenance(180_000)
  if (freemem() < 2e9) throw new Error('Insufficient free host memory for Strata')
  const release = holdStrataLifecycle()
  let handedOff = false
  try {
  const fresh = (await listInstalledStrataModels(true)).find(x => x.id === model.id)
  if (!fresh || fresh.contextWindow !== model.contextWindow || fresh.strataModelName !== model.strataModelName) {
    throw new Error('Strata compatibility or context changed; select the model again')
  }
  const status = obj(await callStrataTool('strata_status', {hardware:false}))
  if (rows(status.running).length || status.loading || obj(status.install).running === true) {
    throw new Error('Another Strata process is running or being installed; no process was stopped')
  }
  const baseUrl = 'http://127.0.0.1:' + port + '/v1'
  let owned = false
  try {
    const result = obj(await callStrataTool('strata_start', {model:model.strataId, port, wait_seconds:180}, 200_000))
    const server = obj(result.server)
    const loading = obj(result.loading)
    owned = (positive(server.pid) && server.port === port) || (positive(loading.pid) && loading.port === port)
    if (!owned) throw new Error('Strata did not confirm a new managed process')
    const end = Date.now() + 60_000
    while (!(await checkStrataHealth(baseUrl,model))) {
      if (Date.now() >= end) throw new Error('Strata did not report the expected loaded model and context')
      await new Promise(resolve => setTimeout(resolve, 1500))
    }
    const pid = positive(server.pid) ? server.pid : positive(loading.pid) ? loading.pid : undefined
    handedOff = true
    return {baseUrl, ...(pid === undefined ? {} : {pid}), stop:async () => {
      // Official MCP owns PID/start-time validation; never use force.
      await callStrataTool('strata_stop', {port,force:false}, 120_000)
      release()
    }}
  } catch (error) {
    if (owned) await callStrataTool('strata_stop', {port,force:false}, 120_000).catch(() => undefined)
    throw error
  }
  } finally { if (!handedOff) release() }
}

/** Download only an explicitly selected official variant, after its live setup plan passes. */
export async function installStrataArtifact(modelId: string): Promise<StrataEntry> {
  const id = modelId.startsWith('strata:') ? modelId.slice(7) : ''
  if (!idOk(id)) throw new Error('Invalid Strata variant')
  await ensureStrataControl()
  await waitForStrataMaintenance()
  const release = holdStrataLifecycle()
  try {
    const existing = (await listInstalledStrataModels(true)).find(x => x.id === modelId)
    if (existing) return existing
    const catalog = obj(await callStrataTool('strata_models', {}))
    const match = rows(catalog.families).flatMap(family => rows(family.sizes).filter(row => row.id === id)
      .map(row => ({family,row}))).find(({family,row}) => family.available !== false && row.offered !== false)
    if (!match || typeof match.family.family !== 'string' || typeof match.row.model !== 'string'
      || !supported(match.row.on_this_pc) || freemem() < 2e9) throw new Error('Strata did not confirm that this variant fits this PC')
    const args = {family:match.family.family,model:match.row.model}
    const status = obj(await callStrataTool('strata_status',{hardware:false}))
    if (rows(status.running).length || status.loading) throw new Error('A Strata model is running; installation did not interrupt it')
    const job = obj(status.install)
    if (job.running === true) {
      if (job.family !== args.family || job.model !== args.model) throw new Error('Another Strata model is being installed')
    } else {
      // The library confirmation authorizes this exact variant only, not another model or an arbitrary command.
      const plan = obj(obj(await callStrataTool('strata_install',{...args,confirm:false},60_000)).plan)
      if (plan.family !== args.family || plan.model !== args.model || plan.disk_short || !positive(plan.context)) {
        throw new Error('Official Strata setup plan was not safe or did not match the requested variant')
      }
      await callStrataTool('strata_install',{...args,context:plan.context,confirm:true},60_000)
    }
    const end = Date.now() + 4 * 60 * 60_000
    while (Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 5000))
      const current = obj(obj(await callStrataTool('strata_status',{hardware:false},60_000)).install)
      if (current.running === true) {
        if (current.family !== args.family || current.model !== args.model) throw new Error('Strata installation identity changed')
        continue
      }
      const installed = (await listInstalledStrataModels(true)).find(x => x.id === modelId)
      if (installed) { invalidateStrataLibrary(); return installed }
      throw new Error('Strata setup did not produce a ready compatible configuration')
    }
    throw new Error('Strata setup is still running; reopen the same variant to resume checking its progress')
  } finally { release() }
}
