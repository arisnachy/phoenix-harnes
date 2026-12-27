import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expertFingerprint } from './qualification.ts'
import type { ExpertId } from './contracts.ts'

type ExpertGpuEvidence={ index:number;uuid:string;driver:string;totalBytes:number;freeBytes:number;hardwareHash:string }
/** The qualified Windows candidate is one CUDA device. Refuse ambiguous multi-GPU placement. */
export function parseExpertGpuEvidence(stdout:string):ExpertGpuEvidence|undefined {
  const lines=stdout.trim().split(/\r?\n/)
  if(lines.length!==1) return undefined
  const parts=lines[0]?.split(',').map(x=>x.trim())
  if(parts?.length!==5) return undefined
  const [index,uuid,driver,total,free]=parts
  if(index!=='0'||!uuid||!/^GPU-[a-f0-9-]{36}$/i.test(uuid)||!driver||!/^\d+(?:\.\d+)+$/.test(driver)
    ||!total||!free||!/^\d+$/.test(total)||!/^\d+$/.test(free)) return undefined
  const totalMiB=Number(total),freeMiB=Number(free)
  if(!Number.isSafeInteger(totalMiB)||totalMiB<=0||!Number.isSafeInteger(freeMiB)||freeMiB<0||freeMiB>totalMiB) return undefined
  const totalBytes=totalMiB*1024**2
  const freeBytes=freeMiB*1024**2
  if(!Number.isSafeInteger(totalBytes)||!Number.isSafeInteger(freeBytes)) return undefined
  return { index:0,uuid,driver,totalBytes,freeBytes,hardwareHash:expertFingerprint(0,uuid.toLowerCase(),driver,totalBytes) }
}
const run=promisify(execFile)
export async function probeExpertGpu(signal:AbortSignal):Promise<ExpertGpuEvidence|undefined> {
  if(process.platform!=='win32') return undefined
  signal.throwIfAborted()
  try {
    const exe=join(process.env.SystemRoot??'C:\\Windows','System32','nvidia-smi.exe')
    const result=await run(exe,['--query-gpu=index,uuid,driver_version,memory.total,memory.free','--format=csv,noheader,nounits'],
      { windowsHide:true,timeout:3000,maxBuffer:8192,signal })
    return parseExpertGpuEvidence(result.stdout)
  }catch{signal.throwIfAborted();return undefined}
}
const gib=1024**3
/** Initial conservative admission floors, not claimed measured maxima. Qualification
 * must run the actual chosen high-precision weights; no automatic IQ/Q4 downgrade.
 */
export function expertResourceProfile(id:ExpertId) {
  const budgets:Record<ExpertId,readonly [number,number]> = {
    'medgemma-fast':[10,10.5],'medgemma-image':[20,8.5],'anatomy-segment':[14,9],'ecg-signal':[8,2],'ecg-image':[12,9],'music-original':[12,10.5],
  }
  const [ram,gpu]=budgets[id]
  return { minimumAvailableBytes:ram*gib,minimumGpuBytes:gpu*gib,waitMs:120_000,gpuWaitMs:5000 }
}
