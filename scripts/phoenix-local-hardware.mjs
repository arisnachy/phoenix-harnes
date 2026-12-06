import { cpus, freemem, totalmem, platform, arch, homedir } from 'node:os'
import { statfs } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function parseNvidiaMemory(text) {
  if(typeof text!=='string'||text.length>65536)return []
  const rows=[]
  for(const line of text.trim().split(/\r?\n/)){
    const cols=line.split(',').map(v=>v.trim())
    if(cols.length!==4||!/^GPU-[a-fA-F0-9-]+$/.test(cols[0])||!/^\d+$/.test(cols[1])||!/^\d+$/.test(cols[2]))continue
    const total=Number(cols[1])*1048576,free=Number(cols[2])*1048576
    if(!Number.isSafeInteger(total)||!Number.isSafeInteger(free)||total<=0||free>total)continue
    const temperature=/^\d+$/.test(cols[3])?Number(cols[3]):null
    rows.push({id:cols[0],totalVramBytes:total,freeVramBytes:free,temperatureC:temperature!==null&&temperature<=150?temperature:null})
  }
  return rows
}

/** Explicit read-only hardware inventory; no stress test, model download or privileged operation. */
export async function probeLocalHardware({diskPath=homedir(),nvidiaExecutable}={}) {
  const disk=await statfs(diskPath,{bigint:true}).then(s=>{
    const bytes=s.bavail*s.bsize
    return bytes>=0n&&bytes<=BigInt(Number.MAX_SAFE_INTEGER)?Number(bytes):null
  }).catch(()=>null)
  let gpuStatus='unknown',gpus=[]
  // Caller must supply an explicitly trusted absolute executable. Never search a project PATH.
  if(typeof nvidiaExecutable==='string'&&isAbsolute(nvidiaExecutable)){
    try {
      const result=await promisify(execFile)(nvidiaExecutable,['--query-gpu=uuid,memory.total,memory.free,temperature.gpu','--format=csv,noheader,nounits'],{timeout:5000,maxBuffer:65536,windowsHide:true})
      gpus=parseNvidiaMemory(result.stdout)
      gpuStatus=gpus.length>0?'observed':'unknown'
    } catch { /* unavailable is not proof that no GPU exists */ }
  }
  return {schema:1,observedAt:new Date().toISOString(),platform:platform(),arch:arch(),cpuThreads:cpus().length,totalRamBytes:totalmem(),freeRamBytes:freemem(),freeDiskBytes:disk,gpuStatus,gpus}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [diskPath,nvidiaExecutable]=process.argv.slice(2)
  console.log(JSON.stringify(await probeLocalHardware({diskPath,nvidiaExecutable}),null,2))
}
