/** Read-only NVIDIA VRAM telemetry. Select one physical GPU; do not sum
 * independent devices into an imaginary shared VRAM pool. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { platform } from 'node:os'
const execute=promisify(execFile)
export function parseNvidiaMemory(csv){
  const rows=String(csv).trim().split(/\r?\n/).filter(Boolean)
  if(rows.length>64)return []
  const seen=new Set(),result=[]
  for(const line of rows){
    const [uuid,total,free,...rest]=line.split(',').map(x=>x.trim())
    if(rest.length||!/^GPU-[0-9a-f-]{36}$/i.test(uuid??'')||!/^\d+$/.test(total??'')||!/^\d+$/.test(free??''))continue
    const totalMiB=Number(total),freeMiB=Number(free)
    if(!Number.isSafeInteger(totalMiB)||!Number.isSafeInteger(freeMiB)||totalMiB<1||freeMiB>totalMiB||seen.has(uuid))continue
    seen.add(uuid);result.push({uuid,totalMiB,freeMiB})
  }
  return result
}
export function selectNvidiaMemory(devices,uuid){
  if(uuid)return devices.find(d=>d.uuid===uuid)??null
  return devices.length===1?devices[0]:null
}
export async function probeNvidiaMemory({uuid,executable,run=execute}={}){
  const win=platform()==='win32'
  const candidates=executable?[executable]:win?[
    join(process.env.SystemRoot||'C:\\Windows','System32','nvidia-smi.exe'),
    join(process.env.ProgramFiles||'C:\\Program Files','NVIDIA Corporation','NVSMI','nvidia-smi.exe'),
  ]:['/usr/bin/nvidia-smi','/usr/local/bin/nvidia-smi']
  for(const path of candidates){
    if(!isAbsolute(path)||(!executable&&!existsSync(path)))continue
    try{
      const {stdout}=await run(path,['--query-gpu=uuid,memory.total,memory.free','--format=csv,noheader,nounits'],{timeout:3000,windowsHide:true,maxBuffer:16384})
      const result=selectNvidiaMemory(parseNvidiaMemory(stdout),uuid)
      if(result)return result
    }catch{/* unknown is not zero measured usage */}
  }
  return null
}
