/** Owner-local append-only prediction records. External outcomes are user reported, not host verified. */
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { OracleResult } from './engine.ts'
import { calibrationReport, type OracleCalibration } from './scientific-intelligence.ts'
type Prediction = {kind:'prediction';id:string;createdAt:string;result:OracleResult;supersedes?:string}
type Outcome = {kind:'outcome';id:string;recordedAt:string;observedAt:string;observedValue:number;source:string;absoluteError:number;brierError?:number;verification:'unverified_report'}
async function records(path:string):Promise<(Prediction|Outcome)[]> {
  try {
    const txt=await readFile(path,'utf8')
    if(txt.length>50_000_000) throw new Error('Registro ORÁCULO demasiado grande para revisar de una vez.')
    return txt.trim()?txt.trim().split('\n').map(line=>JSON.parse(line) as Prediction|Outcome):[]
  } catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error}
}
async function append(path:string,entry:Prediction|Outcome):Promise<void>{
  await mkdir(dirname(path),{recursive:true,mode:0o700})
  await appendFile(path,JSON.stringify(entry)+'\n',{encoding:'utf8',mode:0o600,flag:'a'})
}
/**
 * Append a frozen forecast or scenario; an abstention is not a prediction.
 * @param path - Path to the owner-local JSONL ledger.
 * @param result - Model result to freeze at the current time.
 * @returns The appended entry and its newly assigned identifier.
 */
export async function recordOracle(path:string,result:OracleResult):Promise<Prediction> {
  if(result.status!=='forecast'&&result.status!=='scenario') throw new Error('Una abstención no se registra como predicción.')
  const entry:Prediction={kind:'prediction',id:randomUUID(),createdAt:new Date().toISOString(),result}
  await append(path,entry)
  return entry
}
/**
 * Append a single reported outcome without authenticating its source.
 * @param path - Path to the owner-local JSONL ledger.
 * @param input - Prediction ID, observation time and value, and reported source.
 * @returns The appended observation with applicable error scores.
 */
export async function auditOracle(path:string,input:{id:string;observedAt:string;observedValue:number;source:string}):Promise<Outcome>{
  if(!/^[a-f0-9-]{36}$/i.test(input.id)) throw new Error('ID de pronóstico inválido.')
  if(!Number.isFinite(input.observedValue)) throw new Error('El resultado observado debe ser numérico finito.')
  if(typeof input.source!=='string'||!input.source.trim()||input.source.length>350)throw new Error('Se requiere procedencia del resultado observado.')
  if(!/^\d{4}-\d{2}-\d{2}T/.test(input.observedAt)||!Number.isFinite(Date.parse(input.observedAt)))throw new Error('Fecha del resultado inválida.')
  const rows=await records(path)
  if(rows.some(row=>row.kind==='outcome'&&row.id===input.id))throw new Error('El pronóstico ya fue evaluado; registro inmutable.')
  const pred=rows.find(row=>row.kind==='prediction'&&row.id===input.id)
  if(pred?.kind!=='prediction'||(pred.result.predictedValue===undefined&&pred.result.probabilityPercent===undefined))throw new Error('No existe pronóstico numérico o probabilístico con ese ID.')
  if(pred.result.probabilityPercent!==undefined && input.observedValue!==0 && input.observedValue!==1)throw new Error('Un evento binario solo admite observedValue 0 (no ocurrió) o 1 (ocurrió).')
  if(pred.result.targetAt&&Date.parse(input.observedAt)<Date.parse(pred.result.targetAt))throw new Error('El resultado observado no puede ser anterior al horizonte pronosticado.')
  if(Date.parse(input.observedAt)>Date.now()+60000)throw new Error('La observación no puede estar en el futuro.')
  const entry:Outcome={kind:'outcome',id:input.id,recordedAt:new Date().toISOString(),observedAt:new Date(input.observedAt).toISOString(),observedValue:input.observedValue,source:input.source.trim(),absoluteError:Math.abs(input.observedValue-(pred.result.predictedValue??pred.result.probabilityPercent!/100)),
    ...(pred.result.probabilityPercent===undefined?{}:{brierError:(input.observedValue-pred.result.probabilityPercent/100)**2}),verification:'unverified_report'}
  await append(path,entry)
  return entry
}
/**
 * Summarize frozen predictions and reported outcomes without claiming host verification.
 * @param path - Path to the owner-local JSONL ledger.
 * @returns Counts and mean error scores; a score is null when no applicable outcomes exist.
 */
export async function oracleSummary(path:string):Promise<{total:number;settled:number;binarySettled:number;meanAbsoluteError:number|null;meanBrierScore:number|null;verifiedByHost:0}>{
  const rows=await records(path),pred=rows.filter(row=>row.kind==='prediction'),outcomes=rows.filter((row):row is Outcome=>row.kind==='outcome')
  const binary=outcomes.filter(x=>x.brierError!==undefined)
  return {total:pred.length,settled:outcomes.length,binarySettled:binary.length,
    meanAbsoluteError:outcomes.length?outcomes.reduce((s,x)=>s+x.absoluteError,0)/outcomes.length:null,
    meanBrierScore:binary.length?binary.reduce((s,x)=>s+x.brierError!,0)/binary.length:null,verifiedByHost:0}
}


/**
 * Evaluate only forecasts frozen before their target date; outcomes remain unverified.
 * @param path - Path to the owner-local JSONL ledger.
 * @returns Calibration metrics and the number of excluded retrospective records.
 */
export async function oracleCalibrationLedger(path:string):Promise<OracleCalibration & {retrospectiveExcluded:number}>{
  const all=await records(path)
  const predictions=new Map(all.filter((r):r is Prediction=>r.kind==='prediction').map(r=>[r.id,r]))
  const scores:{predicted:number;observed:boolean}[]=[]
  let retrospectiveExcluded=0
  for(const row of all){
    if(row.kind!=='outcome'||row.brierError===undefined)continue
    const prediction=predictions.get(row.id)
    const p=prediction?.result.probabilityPercent
    if(!prediction||p===undefined||!Number.isFinite(p)||p<0||p>100)continue
    const target=prediction.result.targetAt
    if(!target||Date.parse(prediction.createdAt)>=Date.parse(target)){
      retrospectiveExcluded++
      continue
    }
    if(Date.parse(row.observedAt)<Date.parse(target))continue
    scores.push({predicted:p/100,observed:row.observedValue===1})
  }
  return {...calibrationReport(scores),retrospectiveExcluded}
}



/** A bounded non-sensitive view of frozen forecast versions and their reported outcomes. */
export interface OracleHistoryRow {
  id:string
  createdAt:string
  targetAt?:string
  method:string
  predictedValue?:number
  probabilityPercent?:number
  state:'awaiting-report'|'outcome-reported'
  supersedes?:string
}
/**
 * Read the newest entries in a bounded view of frozen forecasts.
 * @param path - Path to the owner-local JSONL ledger.
 * @param limit - Maximum number of entries, from 1 to 30; defaults to 20.
 * @returns The newest visible forecast entries with their outcome reporting state.
 */
export async function oracleHistory(path:string,limit=20):Promise<OracleHistoryRow[]> {
  if(!Number.isInteger(limit)||limit<1||limit>30)throw new Error('Historial máximo 30 pronósticos.')
  const rows=await records(path)
  const reported=new Set(rows.filter((r):r is Outcome=>r.kind==='outcome').map(r=>r.id))
  return rows.filter((r):r is Prediction=>r.kind==='prediction').slice(-limit).reverse().map(r=>({
    id:r.id,createdAt:r.createdAt,
    ...(r.result.targetAt===undefined?{}:{targetAt:r.result.targetAt}),
    method:r.result.method,
    ...(r.result.predictedValue===undefined?{}:{predictedValue:r.result.predictedValue}),
    ...(r.result.probabilityPercent===undefined?{}:{probabilityPercent:r.result.probabilityPercent}),
    state:reported.has(r.id)?'outcome-reported' as const:'awaiting-report' as const,
    ...(r.supersedes?{supersedes:r.supersedes}:{}),
  }))
}
/**
 * Add a new frozen version without editing the previous entry or its outcome.
 * @param path - Path to the owner-local JSONL ledger.
 * @param previousId - ID of the existing prediction to link as superseded.
 * @param result - New forecast or scenario, with a future target if one is provided.
 * @returns The new ledger entry linked to its predecessor.
 */
export async function reviseOracle(path:string,previousId:string,result:OracleResult):Promise<Prediction>{
  if(!/^[a-f0-9-]{36}$/i.test(previousId))throw new Error('ID anterior inválido.')
  if(result.status!=='forecast'&&result.status!=='scenario')throw new Error('No registrar abstención como actualización.')
  const old=(await records(path)).find((r):r is Prediction=>r.kind==='prediction'&&r.id===previousId)
  if(!old)throw new Error('Pronóstico anterior no localizado en este registro.')
  if(result.targetAt&&Date.parse(result.targetAt)<=Date.now())throw new Error('La nueva proyección exige un horizonte futuro.')
  const row:Prediction={kind:'prediction',id:randomUUID(),createdAt:new Date().toISOString(),result,supersedes:previousId}
  await append(path,row)
  return row
}


/**
 * Find predictions due for independent verification without recording an outcome.
 * @param path - Path to the owner-local JSONL ledger.
 * @returns Up to 20 recent predictions whose target passed and that lack a report.
 */
export async function oracleDuePredictions(path:string):Promise<OracleHistoryRow[]>{
  const rows=await oracleHistory(path,30)
  const now=Date.now()
  return rows.filter(r=>r.state==='awaiting-report'&&r.targetAt!==undefined
    &&Number.isFinite(Date.parse(r.targetAt))&&Date.parse(r.targetAt)<=now).slice(0,20)
}
