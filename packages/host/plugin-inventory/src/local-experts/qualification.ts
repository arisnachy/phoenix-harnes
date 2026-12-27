import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { ExpertId, ExpertModality } from './contracts.ts'

export type ExpertQualificationBinding={
  expertId:ExpertId
  modality:ExpertModality
  runtimeHash:string
  configHash:string
  hardwareHash:string
  baseProfileHash:string
}
export type ExpertQualificationLevel='gpu-worker'|'desktop'
export type ExpertQualificationReceipt={
  schema:1
  binding:ExpertQualificationBinding
  level:ExpertQualificationLevel
  fixtureHash:string
  outputHash:string
  elapsedMs:number
  restored:true
  qualifiedAt:string
  desktopEvidenceHash?:string
}
const modalities:Record<ExpertId,readonly ExpertModality[]>={
  'medgemma-fast':[],'medgemma-image':[],
  'anatomy-segment':['ct-volume','mr-volume'],'ecg-signal':[],'ecg-image':['image','ecg-signal'],'music-original':['text'],
}
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
const bindingKeys=['expertId','modality','runtimeHash','configHash','hardwareHash','baseProfileHash'] as const
function validBinding(v:unknown):v is ExpertQualificationBinding {
  if(!object(v)||typeof v['expertId']!=='string'||!Object.hasOwn(modalities,v['expertId'])) return false
  return modalities[v['expertId'] as ExpertId].includes(v['modality'] as ExpertModality)
    && hash(v['runtimeHash'])&&hash(v['configHash'])&&hash(v['hardwareHash'])&&hash(v['baseProfileHash'])
}
/** Fixed-key digest for Host-owned adapter, runtime and hardware identity. */
export function expertFingerprint(...values:readonly (string|number)[]):string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}
function validReceipt(v:unknown):v is ExpertQualificationReceipt {
  return object(v)&&v['schema']===1&&validBinding(v['binding'])
    &&(v['level']==='gpu-worker'||v['level']==='desktop')
    &&hash(v['fixtureHash'])&&hash(v['outputHash'])
    &&typeof v['elapsedMs']==='number'&&Number.isFinite(v['elapsedMs'])&&v['elapsedMs']>0
    &&v['restored']===true&&typeof v['qualifiedAt']==='string'&&Number.isFinite(Date.parse(v['qualifiedAt']))
    &&(v['level']!=='desktop'||hash(v['desktopEvidenceHash']))
}
export function qualificationMatches(
  v:unknown,binding:ExpertQualificationBinding,minimum:ExpertQualificationLevel,
):v is ExpertQualificationReceipt {
  return validBinding(binding)&&validReceipt(v)&&bindingKeys.every(k=>v.binding[k]===binding[k])
    &&(minimum==='gpu-worker'||minimum==='desktop'&&v.level==='desktop')
}
function within(root:string,path:string):boolean {
  const rel=relative(root,path)
  return rel!==''&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel)
}
async function directory(root:string,create:boolean):Promise<string> {
  const base=await realpath(root)
  const dir=join(base,'qualification')
  if(create) await mkdir(dir,{ recursive:true })
  const info=await lstat(dir)
  if(!info.isDirectory()||info.isSymbolicLink()||!within(base,await realpath(dir))) throw Error('expert-invalid-qualification-directory')
  return dir
}
function fileName(binding:ExpertQualificationBinding):string {
  if(!validBinding(binding)) throw Error('expert-invalid-qualification-binding')
  return binding.expertId+'-'+binding.modality+'.json'
}
/** Only the Host reads this store. No tool/RPC exposes its writer or accepts a claimed receipt. */
export async function loadQualification(
  root:string,binding:ExpertQualificationBinding,minimum:ExpertQualificationLevel,
):Promise<ExpertQualificationReceipt|undefined> {
  try{
    const dir=await directory(root,false)
    const target=join(dir,fileName(binding))
    const info=await lstat(target)
    if(!info.isFile()||info.isSymbolicLink()||info.size>8192||!within(dir,await realpath(target))) return undefined
    const value:unknown=JSON.parse(await readFile(target,'utf8'))
    return qualificationMatches(value,binding,minimum)?value:undefined
  }catch{return undefined}
}
/** Write only fixed, non-user-data fields; caller must have observed actual execution and restoration. */
export async function saveQualification(root:string,receipt:ExpertQualificationReceipt):Promise<void> {
  if(!validReceipt(receipt)) throw Error('expert-invalid-qualification-receipt')
  const existing=await loadQualification(root,receipt.binding,'desktop')
  if(existing&&receipt.level==='gpu-worker') return
  const dir=await directory(root,true)
  const target=join(dir,fileName(receipt.binding))
  const info=await lstat(target).catch(()=>undefined)
  if(info&&(!info.isFile()||info.isSymbolicLink()||!within(dir,await realpath(target)))) throw Error('expert-invalid-qualification-target')
  const { expertId,modality,runtimeHash,configHash,hardwareHash,baseProfileHash }=receipt.binding
  const safe:ExpertQualificationReceipt={ schema:1,binding:{ expertId,modality,runtimeHash,configHash,hardwareHash,baseProfileHash },
    level:receipt.level,fixtureHash:receipt.fixtureHash,outputHash:receipt.outputHash,elapsedMs:receipt.elapsedMs,
    restored:true,qualifiedAt:receipt.qualifiedAt,
    ...(receipt.desktopEvidenceHash===undefined?{}:{ desktopEvidenceHash:receipt.desktopEvidenceHash }) }
  const temp=join(dir,fileName(receipt.binding)+'.'+randomUUID()+'.partial')
  await writeFile(temp,JSON.stringify(safe),{ flag:'wx' })
  await rename(temp,target)
}
