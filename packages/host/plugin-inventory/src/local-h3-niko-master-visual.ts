/** Use the actual retained-frame seam, never a guessed nominal time.
 * A detected visual edit is evidence for review, not an automatic defect. */
export function planNiko12SeamReviews(frames:number,seam:number,cuts:readonly { frame:number }[],naturalEnding=false){
  if((!naturalEnding&&frames!==288)||(naturalEnding&&(frames<288||frames>316))||!Number.isSafeInteger(seam)||seam<7||seam>frames-7
    ||cuts.some(c=>!Number.isSafeInteger(c.frame)||c.frame<1||c.frame>=frames))throw Error('Invalid 12s seam clock')
  const extra=[...new Set(cuts.map(c=>c.frame))].filter(f=>f!==seam)
  const windows=[seam,...extra.slice(0,2)].map((boundaryFrame)=>{
    const sampleOrdinals=[...new Set([Math.max(0,boundaryFrame-6),boundaryFrame-1,boundaryFrame,
      Math.min(frames-1,boundaryFrame+1),Math.min(frames-1,boundaryFrame+6)])].sort((a,b)=>a-b)
    return { boundaryFrame,sampleOrdinals }
  })
  return { windows,remaining:extra.slice(2) }
}
