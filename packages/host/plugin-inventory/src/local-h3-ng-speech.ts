import { corroboratedH3SeseoBounds, h3PronunciationAgreement, independentH3WordTrace, type H3IndependentTokenEvidence, type H3WordEvidence } from './local-h3-dialogue.js'

function requireDefined<T>(value:T|undefined|null):T {
  if(value===undefined||value===null)throw Error('Missing required H3 state.')
  return value
}

export interface NgSpeechTrace { readonly words?:readonly H3WordEvidence[] }
export interface NgSpeechShot { readonly speaker:string;readonly line:string;readonly firstFrame:number;readonly lastExclusive:number }
export interface NgCorroboratedSpeech { readonly speaker:string
  readonly startFrame:number
  readonly endFrame:number
  readonly latestEndFrame:number
  readonly evidence?:'independent-text-and-timed-endpoints'|'independent-exact-timed-pair'|'independent-seseo-timed-triple' }
const fps=24
const words=(s:string)=>s.normalize('NFKC').match(/[\p{L}\p{M}\p{N}]+/gu)??[]
/** Only unique independently matched literal utterances on the actual master timeline.
 * Never project the expected text into invented time bounds or infer speaker identity. */
export function alignNgShotSpeech(shots:readonly NgSpeechShot[],first:NgSpeechTrace|null|undefined,
  second:NgSpeechTrace|null|undefined,language:string,third?:string|null,maxEvidenceSeconds:16|24=16,
  thirdClock?:readonly H3IndependentTokenEvidence[],
):readonly (NgCorroboratedSpeech|undefined)[]{
  function locate(shot:NgSpeechShot,trace:NgSpeechTrace|null|undefined,allowBoundaryUncertainty=false){
    const data=trace?.words
    const wanted=words(shot.line).length
    if(!data||!wanted||data.length>120)return undefined
    const matches:{ start:number;end:number }[]=[]
    for(let i=0;i<data.length;i++){
      const selected:H3WordEvidence[]=[]
      let count=0
      for(let j=i;j<data.length&&count<wanted;j++){
        const w=requireDefined(data[j])
        if(!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.end<w.start||w.start<0||w.end>maxEvidenceSeconds)break
        if(selected.length&&w.start<requireDefined(selected[selected.length-1]).start)break
        selected.push(w);count+=words(w.word).length
      }
      if(count!==wanted||!selected.length)continue
      const start=requireDefined(selected[0]).start,end=requireDefined(selected[selected.length-1]).end
      const padding=allowBoundaryUncertainty?18:0
      if(start*fps<shot.firstFrame-padding||end*fps>shot.lastExclusive+padding||end<=start
        ||end*fps<=shot.firstFrame||start*fps>=shot.lastExclusive)continue
      const text=selected.map(w=>w.word).join(' ')
      if(h3PronunciationAgreement(shot.line,text,text,language))matches.push({ start,end })
    }
    return matches.length===1?matches[0]:undefined
  }
  const literalInThird=(line:string)=>{
    const wanted=words(line),heard=words(third??'')
    if(!wanted.length)return false
    let count=0
    for(let i=0;i<=heard.length-wanted.length;i++){
      const text=heard.slice(i,i+wanted.length).join(' ')
      if(h3PronunciationAgreement(line,text,text,language))count++
    }
    return count===1
  }
  function locateAnchors(shot:NgSpeechShot,trace:NgSpeechTrace|null|undefined,exact:{ start:number;end:number }){
    const wanted=words(shot.line),firstWord=wanted[0],lastWord=wanted.at(-1),data=trace?.words
    if(!firstWord||!lastWord||wanted.length<2||!data||data.length>120)return undefined
    const match=(token:string,word:string)=>h3PronunciationAgreement(token,word,word,language)
    if(data.some((word,i)=>!Number.isFinite(word.start)||!Number.isFinite(word.end)||word.start<0||word.end<word.start
      ||word.end>maxEvidenceSeconds||(i>0&&word.start<requireDefined(data[i-1]).start)))return undefined
    const candidates:{ start:number;end:number }[]=[]
    for(let i=0;i<data.length;i++)for(let j=i+1;j<data.length;j++){
      const a=requireDefined(data[i]),b=requireDefined(data[j])
      if(!match(firstWord,a.word)||!match(lastWord,b.word)||a.start*fps<shot.firstFrame||b.end*fps>shot.lastExclusive
        ||b.end<=a.start)continue
      if(Math.abs(a.start-exact.start)<=.35&&Math.abs(b.end-exact.end)<=.35)candidates.push({ start:a.start,end:b.end })
    }
    return candidates.length===1?candidates[0]:undefined
  }
  const independent=third?independentH3WordTrace(third,thirdClock,maxEvidenceSeconds):undefined
  return shots.map((shot)=>{
    if(!shot.speaker.trim()||shot.speaker.length>80||!Number.isSafeInteger(shot.firstFrame)
      ||!Number.isSafeInteger(shot.lastExclusive)||shot.firstFrame<0||shot.lastExclusive<=shot.firstFrame)return undefined
    let a=locate(shot,first),b=locate(shot,second)
    let anchored=false
    if(!!a!==!!b&&literalInThird(shot.line)){
      if(a)b=locateAnchors(shot,second,a)
      else if(b)a=locateAnchors(shot,first,b)
      anchored=!!a&&!!b
    }
    let exactTimedPair=false
    if((!a||!b)&&independent&&literalInThird(shot.line)){
      const clock=locate(shot,independent,true)
      const candidates=[locate(shot,first,true),locate(shot,second,true)].filter((v):v is { start:number;end:number }=>!!v)
      if(clock){
        const agreement=candidates.find(v=>Math.abs(v.start-clock.start)<=.75&&Math.abs(v.end-clock.end)<=.75
          &&Math.max(v.start,clock.start)*fps>=shot.firstFrame&&Math.min(v.end,clock.end)*fps<=shot.lastExclusive
          &&Math.min(v.end,clock.end)>Math.max(v.start,clock.start))
        if(agreement){a=agreement;b=clock;exactTimedPair=true}
      }
    }
    if((!a||!b)&&independent){
      const segment=(trace:NgSpeechTrace|null|undefined)=>{
        const timed=trace?.words?.filter(w=>w.end*fps>shot.firstFrame&&w.start*fps<shot.lastExclusive)
        const first=timed?.[0],last=timed?.at(-1)
        if(!timed||!first||!last||timed.some(w=>w.start*fps<shot.firstFrame||w.end*fps>shot.lastExclusive))return undefined
        return { text:timed.map(w=>w.word).join(' '),bounds:{ start:first.start,end:last.end },words:timed }
      }
      const f=segment(first),s=segment(second),t=segment(independent)
      const agreed=f&&s&&t?corroboratedH3SeseoBounds(shot.line,f,s,t,language,maxEvidenceSeconds):undefined
      if(agreed&&f&&s&&t){
        const startFrame=Math.ceil(Math.max(f.bounds.start,s.bounds.start,t.bounds.start)*fps)
        const endFrame=Math.floor(Math.min(f.bounds.end,s.bounds.end,t.bounds.end)*fps)
        if(endFrame>startFrame+1)return { speaker:shot.speaker,startFrame,endFrame,
          latestEndFrame:Math.ceil(agreed.end*fps),evidence:'independent-seseo-timed-triple' as const }
      }
    }
    if(!a||!b)return undefined
    const startFrame=Math.ceil(Math.max(a.start,b.start)*fps),endFrame=Math.floor(Math.min(a.end,b.end)*fps)
    if(endFrame<=startFrame+1)return undefined
    return { speaker:shot.speaker,startFrame,endFrame,latestEndFrame:Math.ceil(Math.max(a.end,b.end)*fps),
      ...(exactTimedPair?{ evidence:'independent-exact-timed-pair' as const }:anchored?{ evidence:'independent-text-and-timed-endpoints' as const }:{}) }
  })
}
/** Intersection of two measured non-speech gaps, with words on both sides.
 * Silence without valid word evidence is not permission to remove samples. */
export function findNgVerifiedSeamGap(mixed:readonly number[],first:NgSpeechTrace|null|undefined,
  second:NgSpeechTrace|null|undefined):[number,number]|undefined{
  if(![1,2].includes(mixed.length)||mixed.some((f,i)=>!Number.isSafeInteger(f)||f<0||f!==requireDefined(mixed[0])+i))return undefined
  const start=requireDefined(mixed[0])/fps,end=(requireDefined(mixed[mixed.length-1])+1)/fps
  function gap(trace:NgSpeechTrace|null|undefined):[number,number]|undefined{
    const timeline=trace?.words
    if(!timeline||timeline.length<2||timeline.length>120||timeline.some((w,i)=>!w.word.trim()||!Number.isFinite(w.start)
      ||!Number.isFinite(w.end)||w.start<0||w.end<w.start||w.end>16||(i>0&&w.start<requireDefined(timeline[i-1]).start)))return undefined
    if(timeline.some(w=>w.start<end+.025&&w.end>start-.025))return undefined
    const prev=timeline.filter(w=>w.end<=start-.025).map(w=>w.end)
    const next=timeline.filter(w=>w.start>=end+.025).map(w=>w.start)
    return prev.length&&next.length?[Math.max(...prev),Math.min(...next)]:undefined
  }
  const a=gap(first),b=gap(second)
  return a&&b?[Math.max(a[0],b[0]),Math.min(a[1],b[1])]:undefined
}
