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
    // The scheduler reserves active jobs separately. Measured free memory
    // excludes allocations already resident; include their reservations to
    // avoid counting those twice, with an intentionally conservative CPU cap.
    const free=measure(),used=admission.snapshot().used
    admission.setCapacity({cpu:free.cpu,ramMiB:free.ramMiB+used.ramMiB,vramMiB:free.vramMiB+used.vramMiB})
  }
  refresh()
  const timer=setInterval(()=>{try{refresh()}catch{admission.setCapacity({cpu:0,ramMiB:0,vramMiB:0})}},intervalMs)
  timer.unref?.()
  return ()=>clearInterval(timer)
}
