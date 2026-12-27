import { resolveH3IndependentAsrDirectory, resolveH3Cohere } from './local-h3-independent-asr.ts'
import { execFile } from 'node:child_process'
import { inspectWav } from './qwen-voice-artifact.js'

const script = `import io, json, sys
from faster_whisper import WhisperModel
audio = io.BytesIO(sys.stdin.buffer.read())
requested = sys.argv[1].strip().lower()
language = "es" if requested in ("es", "español", "spanish", "es-do", "es-419") else None
try:
    if sys.argv[3] == "large-v3":
        try:
            model = WhisperModel("large-v3", device="cpu", compute_type="int8", local_files_only=True, cpu_threads=2, num_workers=1)
        except (OSError, ValueError):
            model = WhisperModel("base", device="cpu", compute_type="int8", local_files_only=True, cpu_threads=2, num_workers=1)
    else:
        model = WhisperModel("tiny", device="cpu", compute_type="int8", local_files_only=True, cpu_threads=2, num_workers=1)
except (OSError, ValueError):
    if sys.argv[3] != "large-v3": raise
    print("null")
    sys.exit(0)
segments, _ = model.transcribe(audio, language=language, beam_size=5 if sys.argv[3] == "large-v3" else 4,
    vad_filter=sys.argv[2] in ("ambience", "ambience-timed"),
    vad_parameters=dict(min_silence_duration_ms=320, speech_pad_ms=180), condition_on_previous_text=False, word_timestamps=sys.argv[2] in ("speech", "ambience-timed"))
segments = list(s for s in segments if s.text.strip())
words = [w for s in segments for w in (s.words or []) if w.word.strip() and any(c.isalnum() for c in w.word)]
print(json.dumps({"text": " ".join(s.text.strip() for s in segments),
    "start": min((w.start for w in words), default=None) if words else min((s.start for s in segments), default=None),
    "end": max((w.end for w in words), default=None) if words else max((s.end for s in segments), default=None), "words":[{"word":w.word.strip(),"start":w.start,"end":w.end} for w in words]}, ensure_ascii=False))
`

const independentScript = 'import av, io, json, math, numpy as np, pathlib, sherpa_onnx, sys\n' +
  'root=pathlib.Path(sys.argv[2])\n' +
  'with av.open(io.BytesIO(sys.stdin.buffer.read())) as c:\n' +
  '    res=av.AudioResampler(format="fltp",layout="mono",rate=16000)\n' +
  '    parts=[o.to_ndarray().flatten() for f in c.decode(audio=0) for o in res.resample(f)]\n' +
  '    parts.extend(o.to_ndarray().flatten() for o in res.resample(None))\n' +
  'pcm=np.concatenate(parts).astype(np.float32)\n' +
  `if sys.argv[1]=="cohere":
    import subprocess, tempfile, wave, hashlib
    binaries={
      "sherpa-onnx-offline.exe":"4a530821b4b9fbb0541e3db01af7f76b1eb227a8fc20db7b1e34196545a36e0d",
      "onnxruntime.dll":"7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25",
      "onnxruntime_providers_shared.dll":"551d0e1fe4c227d8542314ba718d52f4379e0c7bfe729a37c59833a884e27b4d"}
    # sherpa-onnx 2.0.4 silently returns empty text on a v2 KV shape error.
    # Only execute the pinned compatible build from an isolated directory.
    with tempfile.TemporaryDirectory() as tmp:
        folder=pathlib.Path(tmp)
        for name,digest in binaries.items():
            data=(root.parent/"sherpa-onnx-nightly-windows-x64-shared"/"bin"/name).read_bytes()
            if hashlib.sha256(data).hexdigest()!=digest: raise ValueError("Unverified ASR runtime")
            (folder/name).write_bytes(data)
        with wave.open(str(folder/"mix.wav"),"wb") as w:
            w.setparams((1,2,16000,0,"NONE",""))
            w.writeframes((np.clip(pcm,-1,1)*32767).astype("<i2").tobytes())
        cmd=[str(folder/"sherpa-onnx-offline.exe"),"--tokens="+str(root/"tokens.txt"),
            "--cohere-transcribe-encoder="+str(root/"cohere-encoder.int8.onnx"),
            "--cohere-transcribe-decoder="+str(root/"cohere-decoder.int8.onnx"),
            "--cohere-transcribe-language=es","mix.wav"]
        result=subprocess.run(cmd,cwd=tmp,timeout=32,capture_output=True,check=True,creationflags=0x08000000)
        out=(result.stdout+b"\\n"+result.stderr).decode("utf8",errors="replace")
        if "Caught exception" in out: raise ValueError("ASR failed")
        row=next(json.loads(x) for x in out.splitlines() if x.startswith("{") and '"text"' in x)
        print(json.dumps({"text":row["text"]}))
    sys.exit(0)
`+
  'rec=sherpa_onnx.OfflineRecognizer.from_transducer(tokens=str(root/"tokens.txt"),encoder=str(root/"encoder.int8.onnx"),' +
  'decoder=str(root/"decoder.int8.onnx"),joiner=str(root/"joiner.int8.onnx"),num_threads=2,sample_rate=16000,' +
  'feature_dim=80,model_type="nemo_transducer",provider="cpu")\n' +
  'stream=rec.create_stream(); stream.accept_waveform(16000,pcm); rec.decode_stream(stream)\n' +
  'r=stream.result; ts=getattr(r,"timestamps",None); ds=getattr(r,"durations",None); toks=getattr(r,"tokens",None); ts=list(ts) if ts is not None else []; ds=list(ds) if ds is not None else []; toks=list(toks) if toks is not None else []\n' +
  'clock=[{"token":str(t),"start":float(s),"end":float(s)+float(d)} for t,s,d in zip(toks,ts,ds)] if len(toks)==len(ts)==len(ds) and 0<len(toks)<=320 and all(math.isfinite(float(s)) and math.isfinite(float(d)) and float(s)>=0 and float(d)>=0 for s,d in zip(ts,ds)) else None\n' +
  'print(json.dumps({"text":r.text,"tokenClock":clock},ensure_ascii=False,allow_nan=False))\n'

/** Optional locally provisioned independent hearing check; never assigns a fabricated time. */
async function transcribeIndependent(
  video:Buffer,modelDir:string,signal:AbortSignal,maxEvidenceSeconds=16.5,engine:'parakeet'|'cohere'='parakeet',
):Promise<H3IndependentSpeech|null> {
  return new Promise((resolve,reject)=>{
    const child=execFile('uv',['run','--offline','--no-project','--with','sherpa-onnx==2.0.4','--with','faster-whisper',
      'python','-I','-X','utf8','-c',independentScript,engine,modelDir],{
      signal,windowsHide:true,timeout:45_000,maxBuffer:65_536,encoding:'utf8',
    },(error,stdout)=>{
      if(signal.aborted){reject(signal.reason);return}
      if(error){resolve(null);return}
      try{
        const value:unknown=JSON.parse(stdout)
        if(typeof value==='string'){resolve({ text:value });return}
        if(!value||typeof value!=='object'||!('text' in value)||typeof value.text!=='string'){resolve(null);return}
        const raw='tokenClock' in value&&Array.isArray(value.tokenClock)?value.tokenClock:undefined
        const tokenClock=raw&&raw.length<=320&&raw.every(t=>t&&typeof t.token==='string'&&typeof t.start==='number'&&typeof t.end==='number'
          &&Number.isFinite(t.start)&&Number.isFinite(t.end)&&t.start>=0&&t.end>=t.start&&t.end<=maxEvidenceSeconds)
          ?raw as H3IndependentTokenEvidence[]:undefined
        resolve({ text:value.text,...(tokenClock?{ tokenClock }:{}) })
      }catch{resolve(null)}
    })
    const input=child.stdin
    if(!input){resolve(null);return}
    input.on('error',()=>signal.aborted?reject(signal.reason):resolve(null))
    input.end(video)
  })
}
/** Never infer a time from an untimed transcript. This additional veto cannot
 * authorize an otherwise rejected render or replace the retained-seam check. */
export function h3CastVote(expected:string,language:string,reads:readonly string[]):boolean|'review'{
  const matches=reads.filter(text=>h3PronunciationAgreement(expected,text,text,language)).length
  if(matches>=2)return true
  const mistakes=reads.filter(text=>!h3PronunciationAgreement(expected,text,text,language))
  const size=tokens(expected).length
  if(mistakes.some((a,i)=>mistakes.slice(i+1).some(b=>
    h3PronunciationAgreement(a,b,b,language)||h3PronunciationAgreement(b,a,a,language)||
    (tokens(a).length>size&&tokens(b).length>size&&
      h3PronunciationAgreement(expected,tokens(a).slice(0,size).join(' '),tokens(b).slice(0,size).join(' '),language)))))return false
  return 'review'
}

export async function hearH3Cast(bytes:Buffer,expected:string,language:string,signal:AbortSignal){
  if(!/^(es(?:-[a-z0-9]+)*|español|spanish)$/iu.test(language.trim()))return undefined
  const dir=await resolveH3IndependentAsrDirectory(signal)
  if(!dir)return undefined
  const cohere=await resolveH3Cohere(dir,signal)
  if(!cohere)return undefined
  const reads:string[]=[]
  for(const [engine,path] of [['cohere',cohere],['parakeet',dir]] as const){
    const result=await transcribeIndependent(bytes,path,signal,16.5,engine)
    if(result)reads.push(result.text)
  }
  if(h3CastVote(expected,language,reads)==='review'||tokens(reads[0]??'').join(' ')!==tokens(reads[1]??'').join(' ')){
    const third=await transcribe(bytes,language,'speech','large-v3',signal,16.5)
    if(third)reads.push(third.text)
  }
  return { reads,verdict:h3CastVote(expected,language,reads) }
}

export async function transcribeH3MasterContext(video:Buffer,seconds:number,signal:AbortSignal){
  if(!Number.isFinite(seconds)||seconds<=0||seconds>60||video.length>48*1024*1024)return null
  const dir=await resolveH3IndependentAsrDirectory(signal)
  return dir?transcribeIndependent(video,dir,signal,seconds+.5):null
}

export interface NativeH3SpeechBounds {
  start: number
  end: number
}
export interface H3WordEvidence { word:string; start:number; end:number }
export interface Transcript {
  text: string
  bounds?: NativeH3SpeechBounds
  words?: readonly H3WordEvidence[]
}
export interface H3IndependentTokenEvidence { token:string;start:number;end:number }
interface H3IndependentSpeech { text:string;tokenClock?:readonly H3IndependentTokenEvidence[] }
export interface H3SpeechEvidence {
  first:Transcript|null
  second:Transcript|null
  third?:string|null
  thirdTokenClock?:readonly H3IndependentTokenEvidence[]
}
const tokens = (value: string): string[] => value.normalize('NFKC').toLocaleLowerCase('es').match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

// Detect an extra spoken phrase despite disagreement on its spelling. Never use
// recognition of a repetition to certify pronunciation or accept a take.
export function repeatedH3Tail(expected:string,first:Transcript,second:Transcript,third:string):boolean {
  const script=tokens(expected),a=tokens(first.text),b=tokens(second.text),c=tokens(third)
  const x=first.bounds,y=second.bounds
  if(script.length<3||!x||!y||!(Math.abs(x.end-y.end)<=.35))return false
  for(let n=3;n<=Math.min(script.length,Math.floor(a.length/2),Math.floor(b.length/2));n++){
    const repeated=(words:string[])=>words.slice(-n).every((word,i)=>word===words[words.length-2*n+i])
    if(!repeated(a)||!repeated(b)||repeated(script))continue
    const tail=script.slice(-n)
    if(!tail.every((w,i)=>w===b[b.length-n+i]))continue
    if(a.length<=script.length||b.length<=script.length||c.length<=script.length)continue
    if(c.at(-1)===tail.at(-1)&&c.slice(0,-2).includes(tail[n-1]??'')
      &&!script.slice(0,-1).includes(tail[n-1]??''))return true
  }
  return false
}

/** Reconstruct actual lexical words from the independent subword clock.
 * No word-time allocation from transcript text, punctuation, or multiword tokens. */
export function independentH3WordTrace(
  text:string,clock:readonly H3IndependentTokenEvidence[]|undefined,maxSeconds:number,
):Transcript|undefined{
  if(!clock?.length||clock.length>320||!Number.isFinite(maxSeconds)||maxSeconds<=0||maxSeconds>60.5)return undefined
  const words:H3WordEvidence[]=[]
  let pending:H3WordEvidence|undefined
  const flush=()=>{if(pending){words.push(pending);pending=undefined}}
  for(const [i,t] of clock.entries()){
    if(typeof t.token!=='string'||!Number.isFinite(t.start)||!Number.isFinite(t.end)||t.start<0||t.end<t.start||t.end>maxSeconds
      ||(i>0&&t.start<(clock[i-1]?.start??Infinity)))return undefined
    const token=t.token.replace(/^▁/u,' ')
    const matches=[...token.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
    if(matches.length>1)return undefined
    const m=matches[0]
    if(!m){flush();continue}
    const value=m[0]
    const offset=m.index??0
    if(offset>0)flush()
    if(!pending)pending={ word:value,start:t.start,end:t.end }
    else{
      if(t.start>pending.end+.35||t.end<pending.end-.025)return undefined
      pending={ word:pending.word+value,start:pending.start,end:Math.max(pending.end,t.end) }
    }
    if(offset+value.length<token.length)flush()
  }
  flush()
  const first=words[0],last=words.at(-1),literal=tokens(text)
  if(!first||!last||words.length>120||last.end<=first.start||words.length!==literal.length
    ||words.some((w,i)=>tokens(w.word).length!==1||tokens(w.word)[0]!==literal[i]))return undefined
  return { text,words,bounds:{ start:first.start,end:last.end } }
}

/** A discrepancy in a spoken phoneme is evidence for review, not proof of bad speech. */
export function h3PronunciationAgreement(expected:string, first:string, second:string, language:string):boolean {
  const wanted=tokens(expected), a=tokens(first), b=tokens(second)
  const es=/^(es(?:-[a-z0-9]+)*|español|spanish)$/iu.test(language.trim())
  const normalize=(w:string)=>w.normalize('NFD').replace(/\u0301/gu,'').normalize('NFC')
  const same=(word:string,read:string|undefined)=>{
    if(read===undefined)return false
    const x=normalize(word),y=normalize(read)
    if(x===y)return true
    return es&&(x.replace(/v/gu,'b')===y.replace(/v/gu,'b')||(x.length>=3&&x.endsWith('s')&&x.slice(0,-1)===y))
  }
  return [a,b].every(read=>read.length===wanted.length&&wanted.every((word,i)=>same(word,read[i])))
}

/** Two independent exact reads are necessary. Pronunciation equivalences stay
 * bounded; independent untimed text never becomes a word timestamp. */
export function resolveStrictH3Speech(
  expected:string,first:Transcript,second:Transcript|null,third:string|null|undefined,language:string,maxEvidenceSeconds=16,
  thirdClock?:readonly H3IndependentTokenEvidence[],
){
  const agree=(read:string)=>h3PronunciationAgreement(expected,read,read,language)
  const a=agree(first.text),b=!!second&&agree(second.text),c=third!==null&&third!==undefined&&agree(third)
  const textVerified=Number(a)+Number(b)+Number(c)>=2
  if(!textVerified&&second&&third){
    const trace=independentH3WordTrace(third,thirdClock,maxEvidenceSeconds)
    const bounds=corroboratedH3SeseoBounds(expected,first,second,trace,language,maxEvidenceSeconds)
    if(bounds)return { textVerified:true,bounds }
  }
  if(!textVerified||!tokens(expected).length)return { textVerified }
  // If one recognizer mis-segmented a word, the independent lexical and timestamped
  // pair can still establish real bounds; never rely on a single timed transcript.
  if(c&&(!a||!b)&&third!==null&&third!==undefined){
    const t=independentH3WordTrace(third,thirdClock,maxEvidenceSeconds)
    const exact=a?first:b?second:undefined
    const left=exact?.bounds,right=t?.bounds
    const timed=exact?.words
    if(left&&right&&timed?.length&&h3PronunciationAgreement(expected,timed.map(w=>w.word).join(' '),t?.text??'',language)
      &&timed.every((w,i)=>Number.isFinite(w.start)&&Number.isFinite(w.end)&&w.start>=0&&w.end>=w.start&&w.end<=maxEvidenceSeconds
        &&(i===0||w.start>=(timed[i-1]?.start??Infinity)))
      &&Math.abs(left.start-(timed[0]?.start??-1))<.05&&Math.abs(left.end-(timed.at(-1)?.end??-1))<.05
      &&Math.abs(left.start-right.start)<=.75&&Math.abs(left.end-right.end)<=.75
      &&Math.max(left.start,right.start)<Math.min(left.end,right.end))
      return { textVerified,bounds:{ start:Math.min(left.start,right.start),end:Math.max(left.end,right.end) } }
  }
  if(!first.bounds||!second?.bounds)return { textVerified }
  const l=first.bounds,r=second.bounds
  if(!(l.start>=0&&l.end>l.start&&l.end<=maxEvidenceSeconds&&r.start>=0&&r.end>r.start&&r.end<=maxEvidenceSeconds))return { textVerified }
  if(!a||!b){
    const literal=tokens(expected),left=literal[0],right=literal.at(-1)
    const endpoint=(trace:Transcript)=>!!left&&!!right&&!!trace.words?.length
      &&h3PronunciationAgreement(left,trace.words[0]?.word??'',trace.words[0]?.word??'',language)
      &&h3PronunciationAgreement(right,trace.words.at(-1)?.word??'',trace.words.at(-1)?.word??'',language)
      &&Math.abs((trace.words[0]?.start??-1)-(trace.bounds?.start??-2))<.05
      &&Math.abs((trace.words.at(-1)?.end??-1)-(trace.bounds?.end??-2))<.05
    if(!endpoint(first)||!endpoint(second)||Math.abs(l.start-r.start)>.35||Math.abs(l.end-r.end)>.35
      ||Math.min(l.end,r.end)<=Math.max(l.start,r.start))return { textVerified }
  }
  return { textVerified,bounds:{ start:Math.min(l.start,r.start),end:Math.max(l.end,r.end) } }
}

/** In Latin American Spanish, c before e/i, z and s can denote the same phoneme.
 * Only promote this spelling ambiguity when all three complete timed readings agree. */
export function corroboratedH3SeseoBounds(expected:string,first:Transcript,second:Transcript,trace:Transcript|undefined,
  language:string,maxSeconds:number):NativeH3SpeechBounds|undefined{
  const locale=language.normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase()
  const latin=/^(?:spanish|espanol|es|es-(?!es(?:-|$))[a-z0-9-]+|spanish \(latin american\)|espanol latino(?:americano)?)$/u
  if(!latin.test(locale))return undefined
  const want=tokens(expected)
  const normalized=(word:string)=>word.normalize('NFD').replace(/\u0301/gu,'').normalize('NFC')
  const seseo=(word:string)=>normalized(word).replace(/c(?=[ei])|z/gu,'s')
  if(!trace?.words||!first.words||!second.words||!first.bounds||!second.bounds||!trace.bounds||want.length<2)return undefined
  const readings=[first,second,trace]
  let ambiguous=false
  for(const reading of readings){
    const heard=tokens(reading.text),words=reading.words
    if(!words||heard.length!==want.length||words.length!==want.length)return undefined
    for(const [i,w] of words.entries()){
      const intended=want[i],actual=heard[i],timed=tokens(w.word)
      if(!intended||!actual||timed.length!==1||timed[0]!==actual||seseo(intended)!==seseo(actual))return undefined
      if(normalized(intended)!==normalized(actual))ambiguous=true
      if(!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<=w.start||w.end>maxSeconds)return undefined
      const other=trace.words[i]
      if(!other||Math.min(w.end,other.end)<=Math.max(w.start,other.start)||Math.abs(w.start-other.start)>.75
        ||Math.abs(w.end-other.end)>.75)return undefined
    }
  }
  if(!ambiguous)return undefined
  const starts=[first.bounds.start,second.bounds.start,trace.bounds.start],ends=[first.bounds.end,second.bounds.end,trace.bounds.end]
  if(Math.max(...starts)-Math.min(...starts)>.75||Math.max(...ends)-Math.min(...ends)>.75)return undefined
  return { start:Math.min(...starts),end:Math.max(...ends) }
}
/** Narrow literal defect proof: two Whisper passes plus a different timed recognizer.
 * Do not treat spelling differences or Spanish regional homophones as a changed spoken vowel. */
export function confirmedH3VowelSubstitution(expected:string,first:Transcript,second:Transcript,third:H3IndependentSpeech,
  language:string,maxSeconds:number):boolean{
  if(!/^(es(?:-[a-z0-9]+)*|español|spanish)$/iu.test(language.trim()))return false
  const wanted=tokens(expected),heard=tokens(first.text),other=tokens(second.text)
  if(['hm','hmm','mmm','mm'].includes(other[0]??''))other.shift()
  const independent=independentH3WordTrace(third.text,third.tokenClock,maxSeconds)
  if(!independent?.words||!first.words||wanted.length<4||heard.length!==wanted.length||other.length!==heard.length
    ||independent.words.length!==heard.length||first.words.length!==heard.length)return false
  const normalized=(word:string)=>word.normalize('NFD').replace(/\u0301/gu,'').normalize('NFC')
  const same=(a:string,b:string)=>normalized(a)===normalized(b)
  if(!heard.every((w,i)=>same(w,other[i]??'')&&same(w,tokens(independent.words?.[i]?.word??'')[0]??'')
    &&same(w,tokens(first.words?.[i]?.word??'')[0]??'')))return false
  const diffs=wanted.flatMap((word,i)=>h3PronunciationAgreement(word,heard[i]??'',heard[i]??'',language)?[]:[i])
  if(diffs.length!==1)return false
  const i=diffs[0]
  if(i===undefined)return false
  const target=wanted[i],actual=heard[i]
  if(!target||!actual)return false
  // Vowel changes are stronger evidence than common regional consonant/spelling variations.
  // Silent u in que/qui/gue/gui cannot establish a vowel difference.
  const vowels=(word:string)=>normalized(word).replace(/([gq])u(?=[ei])/gu,'$1').replace(/[^aeiouü]/gu,'')
  if(target.length<3||actual.length<3||vowels(target)===vowels(actual))return false
  const a=first.words[i],b=independent.words[i]
  if(!a||!b)return false
  return Number.isFinite(a.start)&&Number.isFinite(a.end)&&a.start>=0&&a.end>a.start&&a.end<=maxSeconds
    &&Math.min(a.end,b.end)>Math.max(a.start,b.start)&&Math.abs(a.start-b.start)<=.6&&Math.abs(a.end-b.end)<=.6
}
/**
 * Verify one generated take against the complete script without ignoring extra words.
 * @param video - MiniMax output bytes, not a user-supplied filename.
 * @param expected - Literal spoken line.
 * @param language - Requested dialogue language.
 * @param signal - Generation cancellation and deadline.
 * @param _speaker - Legacy speaker hint; spelling alone no longer decides the review.
 * @param onVerifiedSpeech - Optional bounds from the transcriber, never reported on a rejected take.
 * @param retainedEnd - Latest safe end time of verified speech in the retained shot.
 * @returns Exact dialogue match, mismatch, or a disputed transcript needing review.
 */
export async function verifyLocalH3Dialogue(video: Buffer, expected: string, language: string, signal: AbortSignal,
  _speaker?: string, onVerifiedSpeech?: (bounds: NativeH3SpeechBounds) => void, retainedEnd?: number,
  onConfirmedLateSpeech?: (bounds: NativeH3SpeechBounds) => void, policy?: 'strict-pronunciation',
  onSpeechEvidence?: (evidence:H3SpeechEvidence)=>void, maxEvidenceSeconds:16|16.5|24|24.5=16,
  source:'video'|'voice-guide'='video'): Promise<boolean | 'review'> {
  signal.throwIfAborted()
  if(source==='voice-guide'){
    if(video.length>640000)throw Error('Guía vocal local demasiado grande.')
    inspectWav(video)
  } else if (video.length < 12 || video.length > 25 * 1024 * 1024 || video.toString('ascii', 4, 8) !== 'ftyp') {
    throw Error('No se pudo verificar la voz: el video local no es válido.')
  }
  // VAD can split syllables in music-backed speech. Preserve the full take for literal dialogue.
  const mode = expected.trim() ? 'speech' : policy==='strict-pronunciation'?'ambience-timed':'ambience'
  const wanted = tokens(expected)
  const primary = await transcribe(video, language, mode, 'tiny', signal,maxEvidenceSeconds)
  if (primary === null) throw Error('No se pudo verificar la voz: falta la transcripción local.')
  const heard = tokens(primary.text)
  if (wanted.length === 0 && heard.length === 0 && policy!=='strict-pronunciation') return true
  const spanish = /^(es(?:-[a-z0-9]+)*|español|spanish)$/iu.test(language.trim())
  const match = (expected: string, actual: string | undefined) => expected === actual || (spanish && actual !== undefined
    && (expected.replace(/v/gu, 'b') === actual.replace(/v/gu, 'b')
      || (expected.length >= 3 && expected.endsWith('s') && expected.slice(0, -1) === actual)))
  const exact = (words: string[]) => words.length === wanted.length && wanted.every((word, i) => match(word, words[i]))
  const primaryExact = exact(heard)
  const trimRisk = primaryExact && retainedEnd !== undefined && (!primary.bounds || primary.bounds.end > retainedEnd)
  if (primaryExact && !trimRisk && policy!=='strict-pronunciation') {
    if (primary.bounds) onVerifiedSpeech?.(primary.bounds)
    return true
  }
  const hasLine = (words: string[]) => words.some((_, start) => wanted.every((word, i) => match(word, words[start + i])))
  const showsExtraPhrase = (words: string[]) => words.length - wanted.length >= 4 && hasLine(words)
  // A single noisy transcript is not enough to discard a spoken take. Try a second local model.
  const second = await transcribe(video, language, mode, 'large-v3', signal,maxEvidenceSeconds).catch(() => {
    signal.throwIfAborted()
    return null
  })
  signal.throwIfAborted()
  const checked = second === null ? [] : tokens(second.text)
  // A split word in Tiny plus a written accent in Large can hide an
  // otherwise exact line. Require a second timed reader, including the cut.
  const disputed=!!second&&!primaryExact&&!exact(checked)&&wanted.length>0&&retainedEnd!==undefined
    &&h3PronunciationAgreement(expected,second.text,second.text,language)
  if(policy==='strict-pronunciation'||disputed){
    let independent:H3IndependentSpeech|null|undefined
    if(second&&((wanted.length>0&&!h3PronunciationAgreement(expected,primary.text,second.text,language))
      ||(wanted.length===0&&heard.length>0&&checked.length>0))){
      const independentDir=await resolveH3IndependentAsrDirectory(signal)
      if(independentDir)independent=await transcribeIndependent(video,independentDir,signal,maxEvidenceSeconds)
    }
    signal.throwIfAborted()
    const third=independent?.text??(independent===null?null:undefined)
    onSpeechEvidence?.({ first:primary,second,...(third!==undefined?{ third }:{}),
      ...(independent?.tokenClock?{ thirdTokenClock:independent.tokenClock }:{}) })
    const agreement=resolveStrictH3Speech(expected,primary,second,third,language,maxEvidenceSeconds,independent?.tokenClock)
    if(!agreement.textVerified)return 'review'
    if(wanted.length===0)return true
    if(retainedEnd!==undefined&&(!agreement.bounds||agreement.bounds.end>retainedEnd))return 'review'
    if(agreement.bounds)onVerifiedSpeech?.(agreement.bounds)
    return true
  }
  onSpeechEvidence?.({ first:primary,second })
  // A single leading Spanish vocal reaction does not change the scripted line.
  // Require two independent matching reads, and preserve the whole audible reaction.
  const naturalReaction = (words: string[]) => spanish && wanted.length >= 2
    && words.length === wanted.length + 1 && ['ah', 'oh', 'eh', 'ay'].includes(words[0] ?? '')
  const withoutReaction = (words: string[]) => naturalReaction(words) ? words.slice(1) : words
  const primaryLine = withoutReaction(heard), secondaryLine = withoutReaction(checked)
  // Written acute accents may differ between ASR engines. Require the other read to
  // match the exact spelling; never remove the tilde of n or accept different words.
  const unaccent = (word: string) => word.normalize('NFD').replace(/\u0301/gu, '').normalize('NFC')
  const accentEquivalent = (words: string[]) => words.length === wanted.length
    && wanted.every((word, i) => unaccent(word) === unaccent(words[i] ?? ''))
  if ((naturalReaction(heard) || naturalReaction(checked))
    && ((exact(primaryLine) && accentEquivalent(secondaryLine))
      || (exact(secondaryLine) && accentEquivalent(primaryLine)))) {
    if (primary.bounds && second?.bounds && Math.abs(primary.bounds.end - second.bounds.end) <= .35) {
      const union = { start: Math.min(primary.bounds.start, second.bounds.start),
        end: Math.max(primary.bounds.end, second.bounds.end) }
      if (retainedEnd === undefined || union.end <= retainedEnd) {
        onVerifiedSpeech?.(union)
        return true
      }
      if (primary.bounds.end > retainedEnd + .04 && second.bounds.end > retainedEnd + .04) onConfirmedLateSpeech?.(union)
    }
    return 'review'
  }
  if(second&&heard.length>wanted.length&&checked.length>wanted.length&&wanted.length>=3
    &&!hasLine(checked)){
    const dir=await resolveH3IndependentAsrDirectory(signal)
    const other=dir?await transcribeIndependent(video,dir,signal,maxEvidenceSeconds):null
    signal.throwIfAborted()
    if(other&&repeatedH3Tail(expected,primary,second,other.text))return false
  }
  // A short unsolicited word is a real defect only when a different recognizer
  // and the stronger Whisper pass independently agree. A single noisy read,
  // regional spelling, or a natural vocal reaction still cannot force a rerender.
  if(wanted.length>0&&second!==null&&checked.length>wanted.length
    &&hasLine(checked)&&!naturalReaction(checked)){
    const independentDir=await resolveH3IndependentAsrDirectory(signal)
    const third=independentDir?await transcribeIndependent(video,independentDir,signal,maxEvidenceSeconds):null
    signal.throwIfAborted()
    if(third!==null){
      if(repeatedH3Tail(expected,primary,second,third.text))return false
      const independent=tokens(third.text)
      if(independent.length===checked.length
        &&checked.every((word,i)=>unaccent(word)===unaccent(independent[i]??''))
        &&hasLine(independent))return false
    }
  }
  // Both passes use VAD in ambience mode. An uncorroborated alarm must
  // not cause replacement of actual effects or music.
  if (wanted.length === 0) return second === null || checked.length === 0 ? 'review' : false
  // A correct literal can still cross the protected overlap. Require a matching
  // second reading and independent timing of the same final word before retry.
  let corroboratedLate=false
  if (retainedEnd !== undefined && exact(checked) && primary.bounds && second?.bounds
    && Math.abs(primary.bounds.end - second.bounds.end) <= .35) {
    if (primaryExact && primary.bounds.end > retainedEnd + .04 && second.bounds.end > retainedEnd + .04) {
      // Both complete literals match; preserve the union of their observed word clocks.
      corroboratedLate=true
      onConfirmedLateSpeech?.({ start:Math.min(primary.bounds.start,second.bounds.start),
        end:Math.max(primary.bounds.end,second.bounds.end) })
    } else if(wanted.length >= 4 && heard.length === wanted.length
      && wanted.filter((word, i) => match(word, heard[i])).length * 5 >= wanted.length * 4
      && match(wanted.at(-1) ?? '', heard.at(-1))
      && primary.bounds.end > retainedEnd + .15 && second.bounds.end > retainedEnd + .15) {
      corroboratedLate=true
      onConfirmedLateSpeech?.(second.bounds)
    }
  }
  if (trimRisk) {
    if (exact(checked) && second?.bounds && retainedEnd !== undefined && second.bounds.end <= retainedEnd) {
      onVerifiedSpeech?.(second.bounds)
      return true
    }
    return 'review'
  }


  if (exact(checked) && heard.length <= wanted.length + 1 && second?.bounds
    && retainedEnd!==undefined && second.bounds.end>retainedEnd) {
    if(corroboratedLate)return true
    // An exact stronger read with a late clock is not a safe retained bound.
    // A merged or mis-segmented word in Tiny must not obstruct an independently
    // exact, timed literal, nor allow a one-ear timestamp to extend a shot.
    const independentDir=await resolveH3IndependentAsrDirectory(signal)
    const independent=independentDir?await transcribeIndependent(video,independentDir,signal,maxEvidenceSeconds):null
    signal.throwIfAborted()
    if(independent){
      onSpeechEvidence?.({ first:primary,second,third:independent.text,
        ...(independent.tokenClock?{ thirdTokenClock:independent.tokenClock }:{}) })
      const trace=independentH3WordTrace(independent.text,independent.tokenClock,maxEvidenceSeconds)
      const strict=resolveStrictH3Speech(expected,primary,second,independent.text,language,maxEvidenceSeconds,independent.tokenClock)
      if(strict.textVerified&&strict.bounds&&trace?.bounds&&h3PronunciationAgreement(expected,second.text,trace.text,language)
        &&strict.bounds.start===Math.min(second.bounds.start,trace.bounds.start)
        &&strict.bounds.end===Math.max(second.bounds.end,trace.bounds.end)
        &&second.bounds.end>retainedEnd+.04&&trace.bounds.end>retainedEnd+.04)
        onConfirmedLateSpeech?.(strict.bounds)
    }
    return 'review'
  }
  if (exact(checked) && heard.length <= wanted.length + 1) {
    // Only the matching recognizer can locate the verified line. A disputed
    // Tiny transcript may extend into background effects past the retained cut.
    if (second?.bounds) onVerifiedSpeech?.(second.bounds)
    return true
  }
  if(!primaryExact&&second&&!exact(checked)&&primary.words&&wanted.length>=4&&heard.length===wanted.length){
    const independentDir=await resolveH3IndependentAsrDirectory(signal)
    const third=independentDir?await transcribeIndependent(video,independentDir,signal,maxEvidenceSeconds):null
    signal.throwIfAborted()
    if(third){
      onSpeechEvidence?.({ first:primary,second,third:third.text,...(third.tokenClock?{ thirdTokenClock:third.tokenClock }:{}) })
      const seseo=corroboratedH3SeseoBounds(expected,primary,second,
        independentH3WordTrace(third.text,third.tokenClock,maxEvidenceSeconds),language,maxEvidenceSeconds)
      if(seseo){
        if(retainedEnd===undefined||seseo.end<=retainedEnd){onVerifiedSpeech?.(seseo);return true}
        if(primary.bounds&&second.bounds&&primary.bounds.end>retainedEnd+.04&&second.bounds.end>retainedEnd+.04)
          onConfirmedLateSpeech?.(seseo)
        return 'review'
      }
      if(confirmedH3VowelSubstitution(expected,primary,second,third,language,maxEvidenceSeconds))return false
    }
  }
  if (showsExtraPhrase(heard) && showsExtraPhrase(checked)) return false
  // Reject a substantially different line only when two recognizers agree on what was actually said.
  // Small spelling/phonetic discrepancies alone still stay inconclusive.
  if (wanted.length >= 4 && heard.length >= 4 && heard.length === checked.length
    && heard.filter((word, i) => match(word, checked[i])).length * 5 >= heard.length * 4) {
    const recognized = (words: string[]) => wanted.filter(word => words.some(actual => match(word, actual))).length
    if (recognized(heard) * 2 < wanted.length && recognized(checked) * 2 < wanted.length) return false
  }
  return 'review'
}

/** Strict independent hearing of the actual PCM guide before any expensive video render. */
export async function verifyLocalH3VoiceGuide(wav:Buffer,expected:string,language:string,signal:AbortSignal,maxSeconds:number):Promise<boolean|'review'>{
  if(!expected.trim()||!Number.isFinite(maxSeconds)||maxSeconds<=0)throw Error('Contrato de pronunciación inválido.')
  const cast=await hearH3Cast(wav,expected,language,signal)
  if(cast&&cast.verdict!==true)return cast.verdict
  return await verifyLocalH3Dialogue(wav,expected,language,signal,undefined,undefined,maxSeconds,undefined,'strict-pronunciation',undefined,16,'voice-guide')
}

async function transcribe(video: Buffer, language: string, mode: string, model: 'tiny' | 'large-v3',
  signal: AbortSignal,maxEvidenceSeconds:16|16.5|24|24.5=16): Promise<Transcript | null> {
  return new Promise<Transcript | null>((resolve, reject) => {
    const child = execFile('uv', ['run', '--offline', '--no-project', '--with', 'faster-whisper', 'python',
      '-I', '-X', 'utf8', '-c', script, language, mode, model], {
      signal, windowsHide: true, timeout: model === 'large-v3' ? 90_000 : 75_000, maxBuffer: 65_536, encoding: 'utf8',
    }, (error, stdout) => {
      if (signal.aborted) reject(signal.reason)
      else if (error) reject(Error('No se pudo verificar la voz con el transcriptor local de PHOENIX.'))
      else {
        try {
          const raw: unknown = JSON.parse(stdout)
          if (raw === null && model === 'large-v3') return resolve(null)
          if (typeof raw === 'string') return resolve({ text: raw })
          if (!raw || typeof raw !== 'object' || !('text' in raw) || typeof raw.text !== 'string') throw Error('invalid transcript')
          const { text } = raw
          const start = 'start' in raw ? raw.start : undefined
          const end = 'end' in raw ? raw.end : undefined
          const bounds = typeof start === 'number' && typeof end === 'number'
            && start >= 0 && end > start && end <= maxEvidenceSeconds ? { start, end } : undefined
          const wordData='words' in raw&&Array.isArray(raw.words)?raw.words:undefined
          const wordEvidence=wordData&&wordData.length<=120&&wordData.every(w=>w&&typeof w.word==='string'&&w.word.trim()
            &&typeof w.start==='number'&&typeof w.end==='number'&&Number.isFinite(w.start)&&Number.isFinite(w.end)
            &&w.start>=0&&w.end>=w.start&&w.end<=maxEvidenceSeconds)?wordData as H3WordEvidence[]:undefined
          resolve({ text,...(bounds?{ bounds }:{}),...(wordEvidence?{ words:wordEvidence }:{}) })
        } catch {
          reject(Error('No se pudo verificar la voz: respuesta inválida del transcriptor local.'))
        }
      }
    })
    const input = child.stdin
    if (!input) { reject(Error('No se pudo verificar la voz: falta la entrada local.')); return }
    input.on('error', () => reject(signal.aborted ? signal.reason : Error('No se pudo verificar la pista local.')))
    input.end(video)
  })
}

/** Preserve two real local word-timing traces, not a normalized final transcript. */
export async function inspectH3SpeechEvidence(video:Buffer,language:string,signal:AbortSignal):Promise<H3SpeechEvidence> {
  const first=await transcribe(video,language,'speech','tiny',signal)
  const second=await transcribe(video,language,'speech','large-v3',signal)
  return { first,second }
}
