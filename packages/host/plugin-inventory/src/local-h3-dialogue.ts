import { execFile } from 'node:child_process'

const script = `import io, json, sys
from faster_whisper import WhisperModel
audio = io.BytesIO(sys.stdin.buffer.read())
requested = sys.argv[1].strip().lower()
language = "es" if requested in ("es", "español", "spanish", "es-do", "es-419") else None
model = WhisperModel("tiny", device="cpu", compute_type="int8", local_files_only=True)
segments, _ = model.transcribe(audio, language=language, beam_size=4, vad_filter=sys.argv[2] == "ambience",
    vad_parameters=dict(min_silence_duration_ms=320, speech_pad_ms=180), condition_on_previous_text=False)
print(json.dumps(" ".join(s.text.strip() for s in segments), ensure_ascii=False))
`

const tokens = (value: string) => value.normalize('NFKC').toLocaleLowerCase('es').match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

/**
 * Verify one generated take against the complete script without ignoring extra words.
 * @param video - MiniMax output bytes, not a user-supplied filename.
 * @param expected - Literal spoken line.
 * @param language - Requested dialogue language.
 * @param signal - Generation cancellation and deadline.
 * @returns Whether the recognized words match the line.
 */
export async function verifyLocalH3Dialogue(video: Buffer, expected: string, language: string, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  if (video.length < 12 || video.length > 25 * 1024 * 1024 || video.toString('ascii', 4, 8) !== 'ftyp') {
    throw Error('No se pudo verificar la voz: el video local no es válido.')
  }
  // VAD can split syllables in music-backed speech. Preserve the full take for literal dialogue.
  const mode = expected.trim() ? 'speech' : 'ambience'
  const transcript = await new Promise<string>((resolve, reject) => {
    const child = execFile('uv', ['run', '--offline', '--no-project', '--with', 'faster-whisper', 'python',
      '-I', '-X', 'utf8', '-c', script, language, mode], {
      signal, windowsHide: true, timeout: 75_000, maxBuffer: 65_536, encoding: 'utf8',
    }, (error, stdout) => {
      if (signal.aborted) reject(signal.reason)
      else if (error) reject(Error('No se pudo verificar la voz con el transcriptor local de PHOENIX.'))
      else {
        try {
          const raw: unknown = JSON.parse(stdout)
          if (typeof raw !== 'string') throw Error('invalid transcript')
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
  const wanted = tokens(expected)
  const heard = tokens(transcript)
  return heard.length === wanted.length && wanted.every((word, i) => word === heard[i])
}
