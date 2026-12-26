import { createHash } from 'node:crypto'
import { lstat,readFile,realpath } from 'node:fs/promises'
import { isAbsolute,join,resolve } from 'node:path'

export interface QualifiedNgRuntime { readonly root:string;readonly entry:string;readonly scale16?:true;readonly seamEntry?:string }
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
const equalPath=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b

/** Host-owned, portable qualification. No default laboratory folder or remote executable. */
export async function readQualifiedNgRuntime(marker:string):Promise<QualifiedNgRuntime|undefined>{
  const stat=await lstat(marker).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e})
  if(!stat)return undefined
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)throw Error('Perfil NG local invalido.')
  const config=JSON.parse((await readFile(marker,'utf8')).replace(/^\uFEFF/u,'')) as {
    version?:number
    runtimeRoot?:string
    workerSha?:string
    progressSha?:string
    seamSha?:string
    workerFile?:string
    previewReaderSha?:string
    previewNodeSha?:string
    previewCoreSha?:string
    scaleContractSha?:string
    scaleMediaSha?:string
    scaleSeamSha?:string }
  const root=config.runtimeRoot
  if(config.version!==2||typeof root!=='string'||!isAbsolute(root)||root.startsWith('\\\\')||root.startsWith('//')
    ||[config.workerSha,config.progressSha,config.seamSha].some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/u.test(v)))throw Error('Perfil NG local invalido.')
  const workerFile=config.workerFile??'ng-worker.mjs'
  if(!['ng-worker.mjs','ng-worker-preview.mjs','ng-worker-scale16.mjs'].includes(workerFile))throw Error('Perfil NG local invalido.')
  const files:[string,string|undefined][]=[[workerFile,config.workerSha],['ng-progress.mjs',config.progressSha],['ng-seam-gate.py',config.seamSha]]
  if(workerFile==='ng-worker-preview.mjs'||workerFile==='ng-worker-scale16.mjs')files.push(['preview-reader.mjs',config.previewReaderSha],['comfy/custom_nodes/PHOENIX-NG-Take-Preview/__init__.py',config.previewNodeSha],['comfy/custom_nodes/PHOENIX-NG-Take-Preview/preview_core.py',config.previewCoreSha])
  if(workerFile==='ng-worker-scale16.mjs')files.push(['ng-scale-contract.mjs',config.scaleContractSha],['exact_media.py',config.scaleMediaSha],['ng-seam-gate-scale16.py',config.scaleSeamSha])
  const canonical=await realpath(root)
  const dir=await lstat(root)
  if(!dir.isDirectory()||dir.isSymbolicLink()||!equalPath(resolve(root),canonical))throw Error('Perfil NG local invalido.')
  for(const [name,expected] of files){
    const candidate=join(canonical,name), info=await lstat(candidate)
    if(!info.isFile()||info.isSymbolicLink()||info.size>2*1024*1024||!equalPath(await realpath(candidate),candidate)
      ||digest(await readFile(candidate))!==expected)throw Error('Director NG local no validado.')
  }
  return { root:canonical,entry:join(canonical,workerFile),...(workerFile==='ng-worker-scale16.mjs'?{ scale16:true as const,seamEntry:join(canonical,'ng-seam-gate-scale16.py') }:{}) }
}
