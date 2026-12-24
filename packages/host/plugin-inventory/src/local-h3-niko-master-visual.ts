/** Only the intended opening belongs to an actual retained-shot boundary.
 * Later movement is reviewed over the full shot, not projected onto the seam. */
export function buildNikoBoundaryStoryboard(first:{ ordinal:number;scene:string;anchor:string },
  second:{ ordinal:number;scene:string;anchor:string },frame:number,kind:string):string{
  if(!Number.isSafeInteger(frame)||frame<1)throw Error('Invalid physical boundary')
  const scope='Empalme '+kind+'; fotogramas reales '+(frame-1)+' y '+frame+'. '
  const temporal='No exigir acciones posteriores en esta ventana de empalme. '
    +'Comprueba solo el estado físico, la fase de acción, la causalidad y el movimiento que cruzan estos fotogramas.'
  if(first.ordinal===second.ordinal)return scope+'Contexto de escena, no estado exigido en cada fotograma: '+second.scene.slice(0,850)+'. '+temporal
  return scope+'Estado inicial planificado: '+(second.anchor.trim()||'Continúa el estado real anterior salvo una transición visible.').slice(0,1000)+'. '+temporal
}
/** Review every actual retained-frame join, not just one exact-duration profile.
 * Extra detector candidates are bounded separately; unreviewed cuts remain pending. */
export function planNikoSeamReviews(frames:number,seams:readonly number[],cuts:readonly { frame:number }[]){
  if(!Number.isSafeInteger(frames)||frames<2||!seams.length
    ||seams.some((f,i)=>!Number.isSafeInteger(f)||f<1||f>=frames||(i>0&&f<=(seams[i-1]??-1)))
    ||cuts.some(c=>!Number.isSafeInteger(c.frame)||c.frame<1||c.frame>=frames))throw Error('Invalid master seam clock')
  const extra=[...new Set(cuts.map(c=>c.frame))].filter(f=>!seams.includes(f))
  const windows=[...seams,...extra.slice(0,2)].map(boundaryFrame=>({
    boundaryFrame,sampleOrdinals:[...new Set([Math.max(0,boundaryFrame-6),boundaryFrame-1,boundaryFrame,
      Math.min(frames-1,boundaryFrame+1),Math.min(frames-1,boundaryFrame+6)])].sort((a,b)=>a-b),
  }))
  return { windows,remaining:extra.slice(2) }
}

/** Compatibility wrapper: keep existing exact-duration profile admission independent
 * from the safety check used for all master boundaries. */
export function planNiko12SeamReviews(frames:number,seam:number,cuts:readonly { frame:number }[],naturalEnding=false){
  if((!naturalEnding&&frames!==288)||(naturalEnding&&(frames<288||frames>316))
    ||!Number.isSafeInteger(seam)||seam<7||seam>frames-7)throw Error('Invalid 12s seam clock')
  return planNikoSeamReviews(frames,[seam],cuts)
}
type Window={ boundaryFrame:number;sampleOrdinals:readonly number[] }
type MasterVisualEvidence={
  candidateSha:string
  measured:{ status:string;candidateSha?:string;unreviewedCandidateFrames?:readonly number[] }
  results:readonly {
    window:Window
    verdict:{
      candidateSha:string
      status:string
      frames?:readonly number[]
      findings?:readonly { check:string;decision:string;frames:readonly number[];reason:string }[]
    }
  }[]
  remaining:readonly number[]
}
export type NikoMasterVisualReview={ status:'consistent-samples'|'blocked';boundaries:number[];reason:string }
/** An unresolved physical/action boundary is not a green seam. Do not treat a
 * camera cut, a valid per-shot receipt or an uncorroborated allegation as proof.
 * Preserve candidates on failure; only corroborated mismatch authorizes repair. */
export function assessNikoMasterVisualReview(e:MasterVisualEvidence,expected:readonly Window[]):NikoMasterVisualReview{
  const blocked=new Set<number>([...e.remaining,...(e.measured.unreviewedCandidateFrames??[])])
  const diagnostics:string[]=[]
  if(e.measured.status!=='measured'||e.measured.candidateSha!==e.candidateSha
    ||!/^[a-f0-9]{64}$/u.test(e.candidateSha)){
    expected.forEach(w=>blocked.add(w.boundaryFrame));diagnostics.push('No hay evidencia local vinculada al archivo.')
  }
  for(const w of expected){
    const reports=e.results.filter(r=>r.window.boundaryFrame===w.boundaryFrame)
    const v=reports[0]?.verdict
    if(reports.length!==1||!v||v.candidateSha!==e.candidateSha
      ||JSON.stringify(reports[0]?.window.sampleOrdinals)!==JSON.stringify(w.sampleOrdinals)
      ||w.sampleOrdinals.some(f=>!v.frames?.includes(f))
      ||v.status!=='consistent-samples'||!v.findings?.some(f=>f.check==='continuity')
      ||v.findings.some(f=>f.decision!=='match')){
      blocked.add(w.boundaryFrame)
      const detail=v?.findings?.filter(f=>f.decision!=='match').map(f=>f.check+': '+f.reason).join(' / ')
      diagnostics.push('Fotograma '+w.boundaryFrame+': '+(detail||'evidencia causal no concluyente.'))
    }
  }
  if(e.results.some(r=>!expected.some(w=>w.boundaryFrame===r.window.boundaryFrame))){
    expected.forEach(w=>blocked.add(w.boundaryFrame));diagnostics.push('Recibos de frontera no esperados.')
  }
  if(!expected.length||blocked.size||diagnostics.length)return { status:'blocked',boundaries:[...blocked].sort((a,b)=>a-b),
    reason:diagnostics.join(' ').slice(0,1200)||'Quedan cambios visuales por revisar.' }
  return { status:'consistent-samples',boundaries:expected.map(w=>w.boundaryFrame),reason:'Muestras de todos los empalmes consistentes; no equivale a certificacion audiovisual completa.' }
}


/** Virtual sample labels retain actual source frame mapping on an unassembled cut. */
export function planNikoSourceBoundary(lastRetained:number,currentRetained:number){
  if(!Number.isSafeInteger(lastRetained)||lastRetained<1||!Number.isSafeInteger(currentRetained)||currentRetained<3)
    throw Error('Invalid source boundary clock')
  return { boundaryFrame:2,sampleOrdinals:[0,1,2,3,4],
    sources:[{ source:'prior' as const,frame:Math.max(0,lastRetained-5) },
      { source:'prior' as const,frame:lastRetained },
      { source:'candidate' as const,frame:0 },{ source:'candidate' as const,frame:1 },
      { source:'candidate' as const,frame:Math.min(currentRetained-1,6) }] }
}
type SourceVisualStatus='consistent-samples'|'visual-mismatch'|'not-certified'
export function combineNikoSourceBoundary(scene:SourceVisualStatus,boundary:SourceVisualStatus|undefined){
  return { picture:scene==='consistent-samples'&&(boundary===undefined||boundary==='consistent-samples'),
    confirmedMismatch:scene==='visual-mismatch'||boundary==='visual-mismatch' }
}
