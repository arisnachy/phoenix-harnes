/** Per-physical-shot corroboration of speech-like audio, not speaker identity,
 * pronunciation or safe permission to mute/replace any waveform. */
type TimedWord={ readonly word:string;readonly start:number;readonly end:number }
type TokenClock={ readonly token:string;readonly start:number;readonly end:number }
interface Trace { readonly words?:readonly TimedWord[] }
export interface NgSpeechRangeEvidence {
  readonly first?:Trace|null
  readonly second?:Trace|null
  readonly third?:string|null
  readonly thirdTokenClock?:readonly TokenClock[]
}
export type NgAmbientVoicePolicy='forbidden'|'permitted'|'unspecified'
export interface NgSpeechWindow {
  readonly ordinal:number
  readonly firstFrame:number
  readonly endExclusive:number
  readonly dialogue:string
  readonly ambientVoices:NgAmbientVoicePolicy
  readonly protectedSpeech?:{ readonly firstFrame:number;readonly endExclusive:number }
}
export interface NgExtraSpeechFinding {
  readonly ordinal:number
  readonly firstFrame:number
  readonly endExclusive:number
  readonly status:'corroborated-unplanned-speech-like'|'ambient-voice-evidence'|'speech-like-review'
  readonly agreement:'two-timed-and-independent-timed'|'two-timed-and-independent-text'|'unconfirmed'
  readonly reason:string
  readonly timedOverlapSeconds:number
}
const fps=24
const words=(s:string):string[]=>s.normalize('NFD').replace(/\u0301/gu,'').normalize('NFC').toLocaleLowerCase('es').match(/[\p{L}\p{N}]+/gu)??[]
/** Read a deliberately explicit negative/positive clause, not inferred keywords.
 * A soundscape that allows crowd chatter and forbids foreground dialogue is
 * not a no-voices contract. Ambiguous/unstated plans never authorize a repair.
 * Future typed producer policy is accepted without text parsing. */
export function ngAmbientVoicePolicy(
  audio:{ soundscape?:string;music?:string;ambientVoicePolicy?:NgAmbientVoicePolicy }|undefined,
):NgAmbientVoicePolicy{
  if(!audio)return 'unspecified'
  const policy=audio.ambientVoicePolicy
  if(policy==='forbidden'||policy==='permitted'||policy==='unspecified')return policy
  const clauses=(audio.soundscape??'').normalize('NFKC').toLocaleLowerCase('es').split(/[,;.!]+/u).map(s=>s.trim())
  const isNo=(s:string)=>[
    'no voices','no background voices','sin voces','sin voces de fondo','no human voices','no other voices',
    'sin otras voces','sin voces humanas',
  ].includes(s)
  const no=clauses.some(isNo)
  // Explicit permissive clauses only. A more descriptive soundscape remains
  // unspecified instead of being interpreted as permission to remove voices.
  const isYes=(s:string)=>[
    'background voices allowed','ambient voices allowed','background chatter','crowd chatter','murmullos de fondo',
    'voces de fondo permitidas','voces ambientales permitidas',
  ].includes(s)
  const yes=clauses.some(isYes)
  const conflict=clauses.some(s=>/\b(?:voices?|voces|chatter|murmullos)\b/u.test(s)&&
    !isNo(s)&&!isYes(s)&&!['no dialogue','sin dialogo','sin diálogo'].includes(s))
  const vocalMusic=/\b(?:vocals?|singing|voz cantada|canto|voces)\b/iu.test(audio.music??'')
  return no&&!yes&&!conflict&&!vocalMusic?'forbidden':yes&&!no&&!conflict?'permitted':'unspecified'
}
interface Group { start:number;end:number;tokens:string[] }
function groups(data:readonly TimedWord[]|undefined,windows:readonly NgSpeechWindow[],limit:number){
  if(!data||data.length>160||data.some((x,i)=>typeof x.word!=='string'||!x.word.trim()||!Number.isFinite(x.start)||!Number.isFinite(x.end)||
    x.start<0||x.end<x.start||x.end>limit+.01||(i>0&&x.start<(data[i-1]?.start??Infinity))))return undefined
  return windows.map((w)=>{
    const a=w.firstFrame/fps,b=w.endExclusive/fps
    const rows=data.filter(x=>x.start>=a-.005&&x.end<=b+.005&&words(x.word).length>0)
    const out:Group[]=[]
    for(const row of rows){
      const previous=out.at(-1)
      if(previous&&row.start-previous.end<=.65){previous.end=Math.max(previous.end,row.end);previous.tokens.push(...words(row.word))}
      else out.push({ start:row.start,end:row.end,tokens:words(row.word) })
    }
    return out
  })
}
const stop=new Set(['a','al','de','del','el','la','en','y','o','un','una','unos','unas','es','se','lo','los','las','si','no','que','por','para','con','su','sus','the','a','an','and','of','to','in','is','was','it'])
const informative=(list:readonly string[])=>[...new Set(list.filter(w=>w.length>=3&&!stop.has(w)))]
function near(a:string,b:string):boolean{
  if(a===b)return true
  if(Math.min(a.length,b.length)<3||Math.abs(a.length-b.length)>1)return false
  // One insertion/deletion/substitution only; no translation or broad phonetic rule.
  let i=0,j=0,edits=0
  while(i<a.length&&j<b.length){
    if(a[i]===b[j]){i++;j++;continue}
    if(++edits>1)return false
    if(a.length>=b.length)i++
    if(b.length>=a.length)j++
  }
  return edits+(a.length-i)+(b.length-j)<=1
}
const overlap=(a:Group,b:Group)=>Math.min(a.end,b.end)-Math.max(a.start,b.start)
function lexical(a:readonly string[],b:readonly string[]):boolean{
  const left=informative(a),right=informative(b),used=new Set<string>()
  let exact=0,total=0
  for(const x of left){const m=right.find(y=>!used.has(y)&&y===x)??right.find(y=>!used.has(y)&&near(x,y))
    if(m){used.add(m);total++;if(x===m&&x.length>=4)exact++}}
  return total>=2&&exact>=1
}
function stripExpected(third:string,expected:readonly string[]):string[]{
  let v=words(third)
  for(const text of expected){
    const w=words(text)
    if(!w.length)continue
    // One exact occurrence is expected. Leave hypothetical repeated speech
    // in the independent remainder for review rather than ignoring it all.
    for(let i=0;i+w.length<=v.length;i++)if(w.every((x,k)=>x===v[i+k])){v=[...v.slice(0,i),...v.slice(i+w.length)];break}
  }
  return v
}
function independentGroups(clock:readonly TokenClock[]|undefined,windows:readonly NgSpeechWindow[],limit:number){
  if(clock===undefined)return undefined
  // Token clock is not a word clock. Join raw tokens preserving their BPE
  // boundaries within each range; never project words onto invented timings.
  if(clock.length>320||clock.some((x,i)=>typeof x.token!=='string'||!Number.isFinite(x.start)||!Number.isFinite(x.end)||x.start<0||x.end<x.start||x.end>limit+.01||(i&&x.start<(clock[i-1]?.start??Infinity))))return null
  return windows.map((w)=>{
    const a=w.firstFrame/fps,b=w.endExclusive/fps,rows=clock.filter(x=>x.start>=a-.005&&x.end<=b+.005)
    if(!rows.length)return []
    const out:{ start:number;end:number;tokens:string[] }[]=[]
    let current:TokenClock[]=[]
    const emit=()=>{
      const start=current[0],end=current.at(-1)
      if(start&&end){out.push({ start:start.start,end:end.end,tokens:words(current.map(t=>t.token).join('')) });current=[]}
    }
    for(const x of rows){const previous=current.at(-1);if(previous&&x.start-previous.end>.65)emit();current.push(x)}
    emit();return out
  })
}
export function detectNgExtraSpeech(windows:readonly NgSpeechWindow[],evidence:NgSpeechRangeEvidence|undefined):NgExtraSpeechFinding[]{
  if(!evidence||!windows.length||windows.length>240||windows.some((w,i)=>
    !Number.isSafeInteger(w.firstFrame)||!Number.isSafeInteger(w.endExclusive)||
    !Number.isSafeInteger(w.ordinal)||w.ordinal!==i+1||w.firstFrame<0||w.endExclusive<=w.firstFrame||
    (i>0&&w.firstFrame!==windows[i-1]?.endExclusive)))return []
  const last=windows.at(-1)
  if(!last)return []
  const limit=last.endExclusive/fps
  const expected=windows.map(w=>w.dialogue).filter(Boolean)
  // A speaking shot can also contain an explicitly speech-free region, but
  // only after the host supplies actual corroborated word bounds plus margin.
  const ranges=windows.flatMap((w)=>{
    if(!w.dialogue.trim())return [w]
    const protectedRange=w.protectedSpeech
    if(!protectedRange||!Number.isSafeInteger(protectedRange.firstFrame)||!Number.isSafeInteger(protectedRange.endExclusive)
      ||protectedRange.firstFrame<w.firstFrame||protectedRange.endExclusive>w.endExclusive
      ||protectedRange.endExclusive<=protectedRange.firstFrame)return []
    return [{ ...w,endExclusive:protectedRange.firstFrame },{ ...w,firstFrame:protectedRange.endExclusive }]
      .filter(r=>r.endExclusive-r.firstFrame>=9)
  })
  const first=groups(evidence.first?.words,ranges,limit),second=groups(evidence.second?.words,ranges,limit)
  const independent=independentGroups(evidence.thirdTokenClock,ranges,limit)
  const remaining=stripExpected(evidence.third??'',expected)
  // Build every candidate first, including ambient-permitted ranges, so a
  // legacy untimed independent transcript cannot corroborate two locations.
  const pairs:{ i:number;a:Group;b:Group;overlap:number;lexical:boolean;timed:boolean }[]=[]
  const candidates:NgExtraSpeechFinding[]=[]
  const singleFinding=(w:NgSpeechWindow,g:Group,reason:string):NgExtraSpeechFinding=>({ ordinal:w.ordinal,
    firstFrame:Math.max(w.firstFrame,Math.floor(g.start*fps)),endExclusive:Math.min(w.endExclusive,Math.ceil(g.end*fps)),
    status:w.ambientVoices==='permitted'?'ambient-voice-evidence':'speech-like-review',agreement:'unconfirmed',reason,timedOverlapSeconds:0 })
  ranges.forEach((w,i)=>{
    const a=first?.[i]??[],b=second?.[i]??[]
    const heard=[...a,...b].filter(g=>g.tokens.length>=1&&g.end-g.start>=.15)
    // No forced verdict from missing word times; if text is present but no
    // temporal match, other whole-track checks keep candidate uncertified.
    if(!heard.length)return
    const expectedOverlap=pairCount(a,b)
    if(!expectedOverlap){
      const firstHeard=heard[0]
      if(firstHeard)candidates.push(singleFinding(w,firstHeard,'The timed recognizers disagree or lack a common sustained utterance.'))
      return
    }
    for(const x of a)for(const y of b){
      const o=overlap(x,y);if(o<.35||o/Math.min(x.end-x.start,y.end-y.start)<.60||x.tokens.length<2||y.tokens.length<2)continue
      const combined=[...x.tokens,...y.tokens]
      const lexicalMatch=lexical(remaining,combined)
      const independentTimed=Array.isArray(independent)&&!!independent[i]?.some(z=>
        overlap(z,x)>=.35&&overlap(z,y)>=.35&&lexical(z.tokens,combined))
      pairs.push({ i,a:x,b:y,overlap:o,lexical:lexicalMatch,timed:independentTimed })
    }
  })
  function pairCount(a:Group[],b:Group[]):boolean{
    return a.some(x=>b.some(y=>overlap(x,y)>=.35&&overlap(x,y)/Math.min(x.end-x.start,y.end-y.start)>=.60
      &&x.tokens.length>=2&&y.tokens.length>=2))
  }
  const lexicalCount=pairs.filter(p=>p.lexical).length
  for(const pair of pairs){
    const w=ranges[pair.i]
    if(!w)continue
    // Prefer an actual independent local token clock. Legacy independent
    // text supports location only through the unique overlap of two timed ASRs.
    const corroborated=pair.timed||(independent===undefined&&pair.lexical&&lexicalCount===1)
    const agreement=pair.timed?'two-timed-and-independent-timed':corroborated?'two-timed-and-independent-text':'unconfirmed'
    const status=w.ambientVoices==='permitted'?'ambient-voice-evidence':w.ambientVoices==='forbidden'&&corroborated?'corroborated-unplanned-speech-like':'speech-like-review'
    candidates.push({ ordinal:w.ordinal,firstFrame:Math.max(w.firstFrame,Math.floor(Math.min(pair.a.start,pair.b.start)*fps)),
      endExclusive:Math.min(w.endExclusive,Math.ceil(Math.max(pair.a.end,pair.b.end)*fps)),
      status,agreement,timedOverlapSeconds:pair.overlap,
      reason:status==='corroborated-unplanned-speech-like'?'A sustained utterance is corroborated inside an explicitly forbidden no-dialogue window. Not proof of exact phonemes, speaker identity, or safe waveform repair.':
        status==='ambient-voice-evidence'?'Ambient voices are permitted; assess mix, identity and foreground speech without treating background voices as automatically defective.':
          'Speech-like evidence remains unresolved; no unique independent corroboration or explicit no-voices contract.' })
  }
  return candidates.sort((a,b)=>a.firstFrame-b.firstFrame)
}
export function ngExtraSpeechNotice(findings:readonly NgExtraSpeechFinding[],scriptedLinesCorroborated:boolean):string{
  const confirmed=findings.filter(f=>f.status==='corroborated-unplanned-speech-like')
  if(confirmed.length){
    const locations=confirmed.map(f=>'toma '+f.ordinal+' ('+(f.firstFrame/fps).toFixed(2)+'–'+(f.endExclusive/fps).toFixed(2)+' s)').join(', ')
    return (scriptedLinesCorroborated?'Las lineas previstas estan corroboradas. ':'')+'Detecte habla no prevista corroborada en '+locations+'. La revision queda localizada a ese intervalo; las tomas correctas se conservan. Falta verificar boca y ambiente antes de reparar. '
  }
  if(findings.some(f=>f.status==='speech-like-review'))return 'Hay indicios de voz que aun no puedo distinguir de un sonido de ambiente; no se altera el video sin confirmacion. '
  if(findings.some(f=>f.status==='ambient-voice-evidence'))return 'Se detectaron voces de ambiente permitidas; esto no demuestra un fallo del dialogo. Aun debo comprobar su mezcla y origen. '
  return ''
}
