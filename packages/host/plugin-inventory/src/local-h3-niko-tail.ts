/** A measured discarded sound event, not a semantic sound classifier. */
export function assessDiscardedNikoEnding(beforeDb:readonly number[],tailDb:readonly number[]){
  if(beforeDb.length<2||tailDb.length<1||[...beforeDb,...tailDb].some(n=>!Number.isFinite(n)||n>3||n< -160))
    return { status:'unclear' as const }
  const sorted=[...beforeDb].sort((a,b)=>a-b)
  const lo=sorted[Math.floor((sorted.length-1)/2)],hi=sorted[Math.floor(sorted.length/2)]
  if(lo===undefined||hi===undefined)return { status:'unclear' as const }
  const baseline=(lo+hi)/2
  const peak=Math.max(...tailDb)
  const threshold=Math.max(-30,baseline+12)
  const consecutive=tailDb.some((v,i)=>v>=threshold&&(tailDb[i+1]??-160)>=threshold)
  const impulse=peak>=Math.max(-26,baseline+18)
  return { status:consecutive||impulse?'lost-event' as const:'clear' as const,baseline,peak }
}
