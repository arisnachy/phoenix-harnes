/** The registry permits a bounded qualification; ordinary calls keep their old cap. */
export const LOCAL_H3_ORDINARY_TIMEOUT_MS=60*60_000
export const LOCAL_H3_QUALIFIED_TIMEOUT_MS=120*60_000
interface Scope {
  explicitSplit60:boolean
  hybrid:boolean
  singularity:boolean
  savedOperation:boolean
  standaloneRepair:boolean
  args:Record<string,unknown>
}
export function localH3ExecutionBudgetMs(scope:Scope):number{
  const { args }=scope
  const native=args.nativeAudio
  const exact=scope.explicitSplit60&&scope.hybrid&&scope.singularity&&!scope.savedOperation&&!scope.standaloneRepair
    &&args.durationSeconds===60&&Array.isArray(args.scenes)&&args.scenes.length===15
    &&args.scenes.every(v=>typeof v==='string'&&v.trim().length>0)
    &&!!native&&typeof native==='object'&&!Array.isArray(native)
    &&args.resume!==true&&['seriesId','episode','cast','characters','guideWav','standaloneRepair','standaloneMemoryQualification']
    .every(k=>args[k]===undefined)
  return exact?LOCAL_H3_QUALIFIED_TIMEOUT_MS:LOCAL_H3_ORDINARY_TIMEOUT_MS
}
