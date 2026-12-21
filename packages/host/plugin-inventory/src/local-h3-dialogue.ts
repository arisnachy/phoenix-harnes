import { execFile } from 'node:child_process'

const script = `import io, json, sys
from faster_whisper import WhisperModel
audio = io.BytesIO(sys.stdin.buffer.read())
requested = sys.argv[1].strip().lower()
language = "es" if requested in ("es", "español", "spanish", "es-do", "es-419") else None
try:
    if sys.argv[3] == "large-v3":
        try:
            model = WhisperModel("large-v3", device="cpu", compute_type="int8", local_files_only=True)
        except (OSError, ValueError):
            model = WhisperModel("base", device="cpu", compute_type="int8", local_files_only=True)
    else:
        model = WhisperModel("tiny", device="cpu", compute_type="int8", local_files_only=True)
except (OSError, ValueError):
    if sys.argv[3] != "large-v3": raise
    print("null")
    sys.exit(0)
segments, _ = model.transcribe(audio, language=language, beam_size=4, vad_filter=sys.argv[2] == "ambience",
    vad_parameters=dict(min_silence_duration_ms=320, speech_pad_ms=180), condition_on_previous_text=False)
print(json.dumps(" ".join(s.text.strip() for s in segments), ensure_ascii=False))
`

const tokens = (value: string): string[] => value.normalize('NFKC').toLocaleLowerCase('es').match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

/**
 * Verify one generated take against the complete script without ignoring extra words.
 * @param video - MiniMax output bytes, not a user-supplied filename.
 * @param expected - Literal spoken line.
 * @param language - Requested dialogue language.
 * @param signal - Generation cancellation and deadline.
 * @param _speaker - Legacy speaker hint; spelling alone no longer decides the review.
 * @returns Exact dialogue match, mismatch, or a a disputed transcript needing review.
 */
export async function verifyLocalH3Dialogue(video: Buffer, expected: string, language: string, signal: AbortSignal,
  _speaker?: string): Promise<boolean | 'review'> {
  signal.throwIfAborted()
  if (video.length < 12 || video.length > 25 * 1024 * 1024 || video.toString('ascii', 4, 8) !== 'ftyp') {
    throw Error('No se pudo verificar la voz: el video local no es válido.')
  }
  // VAD can split syllables in music-backed speech. Preserve the full take for literal dialogue.
  const mode = expected.trim() ? 'speech' : 'ambience'
  const wanted = tokens(expected)
  const primary = await transcribe(video, language, mode, 'tiny', signal)
  if (primary === null) throw Error('No se pudo verificar la voz: falta la transcripción local.')
  const heard = tokens(primary)
  if (wanted.length === 0) return heard.length === 0
  const spanish = /^(es(?:-[a-z0-9]+)*|español|spanish)$/iu.test(language.trim())
  const match = (expected: string, actual: string | undefined) => expected === actual || (spanish && actual !== undefined
    && (expected.replace(/v/gu, 'b') === actual.replace(/v/gu, 'b')
      || (expected.length >= 3 && expected.endsWith('s') && expected.slice(0, -1) === actual)))
  const exact = (words: string[]) => words.length === wanted.length && wanted.every((word, i) => match(word, words[i]))
  if (exact(heard)) return true
  const hasLine = (words: string[]) => words.some((_, start) => wanted.every((word, i) => match(word, words[start + i])))
  const showsExtraPhrase = (words: string[]) => words.length - wanted.length >= 4 && hasLine(words)
  // A single noisy transcript is not enough to discard a spoken take. Try a second local model.
  const second = await transcribe(video, language, mode, 'large-v3', signal).catch(() => {
    signal.throwIfAborted()
    return null
  })
  signal.throwIfAborted()
  const checked = second === null ? [] : tokens(second)
  if (exact(checked) && heard.length <= wanted.length + 1) return true
  if (showsExtraPhrase(heard) && showsExtraPhrase(checked)) return false
  return 'review'
}

async function transcribe(video: Buffer, language: string, mode: string, model: 'tiny' | 'large-v3',
  signal: AbortSignal): Promise<string | null> {
  return new Promise<string | null>((resolve, reject) => {
    const child = execFile('uv', ['run', '--offline', '--no-project', '--with', 'faster-whisper', 'python',
      '-I', '-X', 'utf8', '-c', script, language, mode, model], {
      signal, windowsHide: true, timeout: model === 'large-v3' ? 20_000 : 75_000, maxBuffer: 65_536, encoding: 'utf8',
    }, (error, stdout) => {
      if (signal.aborted) reject(signal.reason)
      else if (error) reject(Error('No se pudo verificar la voz con el transcriptor local de PHOENIX.'))
      else {
        try {
          const raw: unknown = JSON.parse(stdout)
          if (typeof raw !== 'string' && !(raw === null && model === 'large-v3')) throw Error('invalid transcript')
          resolve(raw)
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
