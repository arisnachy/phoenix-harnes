import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

export const H3_INDEPENDENT_ASR_FILES=['tokens.txt','encoder.int8.onnx','decoder.int8.onnx','joiner.int8.onnx'] as const
type ModelFile=typeof H3_INDEPENDENT_ASR_FILES[number]
type Marker={ version:1;model:'parakeet-v3-int8';directory:string;sha256:Record<ModelFile,string> }
const markerPath=()=>join(homedir(),'.phoenix','video-h3-independent-asr.json')
const hex=/^[a-f0-9]{64}$/u
const samePath=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
const localAbsolute=(p:string)=>isAbsolute(p)&&!p.startsWith('\\\\')&&!p.startsWith('//')&&samePath(resolve(p),p)
const sameFile=(a:Awaited<ReturnType<typeof lstat>>,b:Awaited<ReturnType<typeof lstat>>)=>
  a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs
const shape=(value:unknown):value is Marker=>{
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const m=value as Marker
  return m.version===1&&m.model==='parakeet-v3-int8'&&typeof m.directory==='string'&&localAbsolute(m.directory)
    &&!!m.sha256&&typeof m.sha256==='object'&&!Array.isArray(m.sha256)
    &&Object.keys(m.sha256).length===H3_INDEPENDENT_ASR_FILES.length
    &&H3_INDEPENDENT_ASR_FILES.every(f=>typeof m.sha256[f]==='string'&&hex.test(m.sha256[f]))
}

/** Trusted user-local installation record. Never derives a model path from a
 * prompt, never downloads, and never trusts a changed or incomplete marker.
 * Hash every file at the rare tie-break invocation; no stale validation cache. */
export async function resolveH3IndependentAsrDirectory(signal:AbortSignal,options:{
  marker?:string
  environmentDirectory?:string
}={}):Promise<string|undefined>{
  signal.throwIfAborted()
  const file=options.marker??markerPath()
  try{
    let markerStat:Awaited<ReturnType<typeof lstat>>
    try{markerStat=await lstat(file)}catch(error){
      signal.throwIfAborted()
      if((error as NodeJS.ErrnoException).code==='ENOENT')
        return (options.environmentDirectory??process.env.PHOENIX_H3_PARAKEET_DIR)?.trim()||undefined
      return undefined
    }
    if(!markerStat.isFile()||markerStat.isSymbolicLink()||markerStat.size<2||markerStat.size>4096)return undefined
    const content=await readFile(file,{ signal,encoding:'utf8' })
    if(!sameFile(markerStat,await lstat(file)))return undefined
    const config:unknown=JSON.parse(content)
    if(!shape(config))return undefined
    const dir=await realpath(config.directory),dirStat=await lstat(config.directory)
    if(!samePath(dir,config.directory)||!dirStat.isDirectory()||dirStat.isSymbolicLink())return undefined
    for(const name of H3_INDEPENDENT_ASR_FILES){
      signal.throwIfAborted()
      const path=join(dir,name),stat=await lstat(path)
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||!samePath(await realpath(path),path))return undefined
      const hash=createHash('sha256')
      for await(const chunk of createReadStream(path,{ signal }))hash.update(chunk)
      if(hash.digest('hex')!==config.sha256[name]||!sameFile(stat,await lstat(path)))return undefined
    }
    if(!sameFile(markerStat,await lstat(file))||!samePath(await realpath(config.directory),dir))return undefined
    return dir
  }catch{
    signal.throwIfAborted()
    return undefined
  }
}

// Resolve only the pinned, CPU-only Spanish transcriber. A different installation
// may provide the same verified weights on another drive.
const cohereFiles = {
  'cohere-decoder.int8.onnx':'2cf352c3c11f894d5bee528a5adbaa66751dd541655996085e3fb0d7a52ed706',
  'cohere-encoder.int8.onnx':'7625f9d004119645e2060e4838ac89eeece62b7908d69b210a4d33af56723104',
  'tokens.txt':'21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899',
}
export async function resolveH3Cohere(parakeet:string,signal:AbortSignal):Promise<string|undefined>{
  const dir=process.env.PHOENIX_H3_COHERE_DIR?.trim()||resolve(parakeet,'../..','cohere-v2-nano-int8-trial','sherpa-onnx-cohere-transcribe-2.0-nano-int8')
  if(!localAbsolute(dir))throw Error('Invalid Cohere directory')
  try{await lstat(dir)}catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT'&&!process.env.PHOENIX_H3_COHERE_DIR)return undefined
    throw error
  }
  if(!samePath(await realpath(dir),dir))throw Error('Cohere directory changed')
  for(const [file,expected] of Object.entries(cohereFiles)){
    const path=join(dir,file),stat=await lstat(path)
    if(!stat.isFile()||stat.isSymbolicLink())throw Error('Missing Cohere weights')
    const hash=createHash('sha256')
    for await(const chunk of createReadStream(path,{ signal })){if(!Buffer.isBuffer(chunk))throw Error('Invalid weight block');hash.update(chunk)}
    if(hash.digest('hex')!==expected||!sameFile(stat,await lstat(path)))throw Error('Cohere weights changed')
  }
  return dir
}
