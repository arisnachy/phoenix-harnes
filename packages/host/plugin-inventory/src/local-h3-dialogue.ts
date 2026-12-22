import { execFile } from 'node:child_process'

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
    vad_filter=sys.argv[2] == "ambience",
    vad_parameters=dict(min_silence_duration_ms=320, speech_pad_ms=180), condition_on_previous_text=False, word_timestamps=sys.argv[2] == "speech")
segments = list(s for s in segments if s.text.strip())
words = [w for s in segments for w in (s.words or []) if w.word.strip() and any(c.isalnum() for c in w.word)]
print(json.dumps({"text": " ".join(s.text.strip() for s in segments),
    "start": min((w.start for w in words), default=None) if words else min((s.start for s in segments), default=None),
    "end": max((w.end for w in words), default=None) if words else max((s.end for s in segments), default=None)}, ensure_ascii=False))
`

const independentScript = 'import av, io, json, numpy as np, pathlib, sherpa_onnx, sys\n' +
  'root=pathlib.Path(sys.argv[2])\n' +
  'with av.open(io.BytesIO(sys.stdin.buffer.read())) as c:\n' +
  '    res=av.AudioResampler(format="fltp",layout="mono",rate=16000)\n' +
  '    parts=[o.to_ndarray().flatten() for f in c.decode(audio=0) for o in res.resample(f)]\n' +
  '    parts.extend(o.to_ndarray().flatten() for o in res.resample(None))\n' +
  'pcm=np.concatenate(parts).astype(np.float32)\n' +
  'rec=sherpa_onnx.OfflineRecognizer.from_transducer(tokens=str(root/"tokens.txt"),encoder=str(root/"encoder.int8.onnx"),' +
  'decoder=str(root/"decoder.int8.onnx"),joiner=str(root/"joiner.int8.onnx"),num_threads=2,sample_rate=16000,' +
  'feature_dim=80,model_type="nemo_transducer",provider="cpu")\n' +
  'stream=rec.create_stream(); stream.accept_waveform(16000,pcm); rec.decode_stream(stream)\n' +
  'print(json.dumps({"text":stream.result.text},ensure_ascii=False))\n'

/** Optional locally provisioned independent hearing check; never assigns a fabricated time. */
async function transcribeIndependent(video:Buffer,modelDir:string,signal:AbortSignal):Promise<string|null> {
  return new Promise((resolve,reject)=>{
    const child=execFile('uv',['run','--offline','--no-project','--with','sherpa-onnx==2.0.4','--with','faster-whisper',
      'python','-I','-X','utf8','-c',independentScript,'parakeet',modelDir],{
      signal,windowsHide:true,timeout:45_000,maxBuffer:65_536,encoding:'utf8',
    },(error,stdout)=>{
      if(signal.aborted){reject(signal.reason);return}
      if(error){resolve(null);return}
      try{
        const value:unknown=JSON.parse(stdout)
        if(typeof value==='string'){resolve(value);return}
        resolve(value&&typeof value==='object'&&'text' in value&&typeof value.text==='string'?value.text:null)
      }catch{resolve(null)}
    })
    const input=child.stdin
    if(!input){resolve(null);return}
    input.on('error',()=>signal.aborted?reject(signal.reason):resolve(null))
    input.end(video)
  })
}
export interface NativeH3SpeechBounds {
  start: number
  end: number
}
interface Transcript {
  text: string
  bounds?: NativeH3SpeechBounds
}
const tokens = (value: string): string[] => value.normalize('NFKC').toLocaleLowerCase('es').match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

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
  onConfirmedLateSpeech?: (bounds: NativeH3SpeechBounds) => void): Promise<boolean | 'review'> {
  signal.throwIfAborted()
  if (video.length < 12 || video.length > 25 * 1024 * 1024 || video.toString('ascii', 4, 8) !== 'ftyp') {
    throw Error('No se pudo verificar la voz: el video local no es válido.')
  }
  // VAD can split syllables in music-backed speech. Preserve the full take for literal dialogue.
  const mode = expected.trim() ? 'speech' : 'ambience'
  const wanted = tokens(expected)
  const primary = await transcribe(video, language, mode, 'tiny', signal)
  if (primary === null) throw Error('No se pudo verificar la voz: falta la transcripción local.')
  const heard = tokens(primary.text)
  if (wanted.length === 0 && heard.length === 0) return true
  const spanish = /^(es(?:-[a-z0-9]+)*|español|spanish)$/iu.test(language.trim())
  const match = (expected: string, actual: string | undefined) => expected === actual || (spanish && actual !== undefined
    && (expected.replace(/v/gu, 'b') === actual.replace(/v/gu, 'b')
      || (expected.length >= 3 && expected.endsWith('s') && expected.slice(0, -1) === actual)))
  const exact = (words: string[]) => words.length === wanted.length && wanted.every((word, i) => match(word, words[i]))
  const primaryExact = exact(heard)
  const trimRisk = primaryExact && retainedEnd !== undefined && (!primary.bounds || primary.bounds.end > retainedEnd)
  if (primaryExact && !trimRisk) {
    if (primary.bounds) onVerifiedSpeech?.(primary.bounds)
    return true
  }
  const hasLine = (words: string[]) => words.some((_, start) => wanted.every((word, i) => match(word, words[start + i])))
  const showsExtraPhrase = (words: string[]) => words.length - wanted.length >= 4 && hasLine(words)
  // A single noisy transcript is not enough to discard a spoken take. Try a second local model.
  const second = await transcribe(video, language, mode, 'large-v3', signal).catch(() => {
    signal.throwIfAborted()
    return null
  })
  signal.throwIfAborted()
  const checked = second === null ? [] : tokens(second.text)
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
  // A short unsolicited word is a real defect only when a different recognizer
  // and the stronger Whisper pass independently agree. A single noisy read,
  // regional spelling, or a natural vocal reaction still cannot force a rerender.
  const independentDir=process.env.PHOENIX_H3_PARAKEET_DIR?.trim()
  if(independentDir&&wanted.length>0&&second!==null&&checked.length>wanted.length
    &&hasLine(checked)&&!naturalReaction(checked)){
    const third=await transcribeIndependent(video,independentDir,signal)
    signal.throwIfAborted()
    if(third!==null){
      const independent=tokens(third)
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
  if (retainedEnd !== undefined && exact(checked) && primary.bounds && second?.bounds
    && Math.abs(primary.bounds.end - second.bounds.end) <= .35) {
    if (primaryExact && primary.bounds.end > retainedEnd + .04 && second.bounds.end > retainedEnd + .04) {
      // Both complete literals match; preserve the union of their observed word clocks.
      onConfirmedLateSpeech?.({ start:Math.min(primary.bounds.start,second.bounds.start),
        end:Math.max(primary.bounds.end,second.bounds.end) })
    } else if(wanted.length >= 4 && heard.length === wanted.length
      && wanted.filter((word, i) => match(word, heard[i])).length * 5 >= wanted.length * 4
      && match(wanted.at(-1) ?? '', heard.at(-1))
      && primary.bounds.end > retainedEnd + .15 && second.bounds.end > retainedEnd + .15) {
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


  if (exact(checked) && heard.length <= wanted.length + 1) {
    // Only the matching recognizer can locate the verified line. A disputed
    // Tiny transcript may extend into background effects past the retained cut.
    if (second?.bounds) onVerifiedSpeech?.(second.bounds)
    return true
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

async function transcribe(video: Buffer, language: string, mode: string, model: 'tiny' | 'large-v3',
  signal: AbortSignal): Promise<Transcript | null> {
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
            && start >= 0 && end > start && end <= 16 ? { start, end } : undefined
          resolve(bounds ? { text, bounds } : { text })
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
