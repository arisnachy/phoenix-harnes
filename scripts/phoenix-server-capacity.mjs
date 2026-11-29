/** Conservative local capacity discovery. GPU budget remains zero until a trusted
 * runtime supplies measured available VRAM; no assumption based on GPU name. */
import { availableParallelism, freemem, totalmem } from 'node:os'
const MiB=1024*1024
export function detectServerCapacity({parallelism=availableParallelism(),freeBytes=freemem(),totalBytes=totalmem(),reservedRamMiB=4096,reservedCpu=1,availableVramMiB=0,reservedVramMiB=512}={}){
  if(![parallelism,freeBytes,totalBytes,reservedRamMiB,reservedCpu,availableVramMiB,reservedVramMiB].every(x=>Number.isSafeInteger(x)&&x>=0)||parallelism<1||freeBytes>totalBytes)throw new Error('invalid hardware measurement')
  return {
    cpu:Math.max(0,parallelism-reservedCpu),
    ramMiB:Math.max(0,Math.floor(Math.min(freeBytes,totalBytes)/MiB)-reservedRamMiB),
    vramMiB:Math.max(0,availableVramMiB-reservedVramMiB),
  }
}
export function refreshServerCapacity(admission,measure=detectServerCapacity,{intervalMs=5000}={}){
  if(!Number.isSafeInteger(intervalMs)||intervalMs<1000)throw new Error('invalid refresh interval')
  const refresh=()=>{
    // Keep the measured-free budget conservative: a reserved job may not
    // have allocated its memory yet, so adding its reservation is unsafe.
    admission.setCapacity(measure())
  }
  refresh()
  const timer=setInterval(()=>{try{refresh()}catch{admission.setCapacity({cpu:0,ramMiB:0,vramMiB:0})}},intervalMs)
  timer.unref?.()
  return ()=>clearInterval(timer)
}

/** Refresh asynchronous telemetry without overlapping probes. Initial failure
 * is fail-closed; CPU/RAM may still be used if the GPU probe reports unknown. */
export async function startServerTelemetry(admission,measure,{intervalMs=5000}={}){
  if(typeof measure!=='function'||!Number.isSafeInteger(intervalMs)||intervalMs<1000)throw new Error('invalid telemetry options')
  let closed=false,busy=false
  async function refresh(){
    if(closed||busy)return
    busy=true
    try{
      const capacity=await measure()
      if(!closed)admission.setCapacity(capacity)
    }catch{
      if(!closed)admission.setCapacity({cpu:0,ramMiB:0,vramMiB:0})
    }finally{busy=false}
  }
  await refresh()
  const timer=setInterval(()=>{void refresh()},intervalMs)
  timer.unref?.()
  return ()=>{closed=true;clearInterval(timer)}
}
