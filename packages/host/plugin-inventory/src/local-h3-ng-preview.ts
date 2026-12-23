import { createHash } from 'node:crypto'
import { lstat,readFile,realpath } from 'node:fs/promises'
import { basename,join,resolve } from 'node:path'
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const hex=/^[a-f0-9]{64}$/u
const stem=/^take-(\d{4})-[a-f0-9]{32}\.mp4$/u
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
export function ngPreviewJobId(value:unknown):string|undefined{
  if(!value||typeof value!=='object')return undefined
  const r=value as { type?:unknown;jobId?:unknown }
  return r.type==='ng-job-start'&&typeof r.jobId==='string'&&uuid.test(r.jobId)?r.jobId:undefined
}
/** Only the exact owned worker IPC job may publish candidate bytes. */
export async function readNgCandidatePreview(root:string,jobId:string,total:number,value:unknown):Promise<{ ordinal:number
  data:Buffer }|undefined>{
  if(!uuid.test(jobId)||!value||typeof value!=='object')return undefined
  const r=value as { type?:unknown
    jobId?:unknown
    ordinal?:unknown
    total?:unknown
    state?:unknown
    previewPath?:unknown
    sha256?:unknown
    bytes?:unknown
    seamFinalized?:unknown }
  if(r.type!=='ng-take-preview'||r.jobId!==jobId||r.total!==total||r.state!=='candidate'||r.seamFinalized!==false
    ||typeof r.ordinal!=='number'||!Number.isSafeInteger(r.ordinal)||r.ordinal<1||r.ordinal>total||typeof r.previewPath!=='string'
    ||typeof r.sha256!=='string'||!hex.test(r.sha256)||typeof r.bytes!=='number'||!Number.isSafeInteger(r.bytes)||r.bytes<12||r.bytes>24_000_000)return undefined
  const name=basename(r.previewPath),match=stem.exec(name)
  if(!match||Number(match[1])!==r.ordinal)return undefined
  const canonical=await realpath(root)
  const expected=join(canonical,'jobs',jobId,'output','phoenix-take-previews',name)
  if(!same(resolve(r.previewPath),expected))return undefined
  try{
    const st=await lstat(expected)
    if(!st.isFile()||st.isSymbolicLink()||st.size!==r.bytes||!same(await realpath(expected),expected))return undefined
    const data=await readFile(expected)
    if(data.length!==r.bytes||data.toString('ascii',4,8)!=='ftyp'||createHash('sha256').update(data).digest('hex')!==r.sha256)return undefined
    return { ordinal:r.ordinal,data }
  }catch{return undefined}
}
