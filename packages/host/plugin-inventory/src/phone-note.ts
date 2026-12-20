import { execFile } from 'node:child_process'

const script = `import io, sys, av
from faster_whisper import WhisperModel
data = sys.stdin.buffer.read()
with av.open(io.BytesIO(data), format='ogg') as src:
    if len(src.streams) != 1 or src.streams.audio[0].codec_context.name != 'opus':
        raise ValueError('unsupported audio')
    duration = 0
    for frame in src.decode(audio=0):
        duration += frame.samples / frame.sample_rate
        if duration > 181:
            raise ValueError('duration')
model = WhisperModel('tiny', device='cpu', compute_type='int8', local_files_only=True)
segments, _ = model.transcribe(io.BytesIO(data), beam_size=3, vad_filter=True, condition_on_previous_text=False)
print(' '.join(s.text.strip() for s in segments if s.no_speech_prob < 0.6))
`

/**
 * Transcribe a paired owner's finite Opus note locally without persisting audio.
 * @param response - Authenticated Telegram file response.
 * @param signal - Receiver cancellation and deadline.
 * @returns Speech text for the ordinary chat gateway.
 */
export async function transcribeNote(response: Response, signal: AbortSignal): Promise<string> {
  const reader = response.body?.getReader()
  if (!response.ok || !reader) throw Error('telegram-note-unavailable')
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const item = await reader.read()
      if (item.done) break
      bytes += item.value.byteLength
      if (bytes > 8_388_608) throw Error('telegram-note-limit')
      chunks.push(item.value)
    }
  } finally {
    await reader.cancel()
  }
  const audio = Buffer.concat(chunks)
  if (audio.toString('ascii', 0, 4) !== 'OggS') throw Error('telegram-note-format')
  return new Promise((resolve, reject) => {
    const child = execFile('uv', ['run', '--offline', '--no-project', '--with', 'faster-whisper',
      'python', '-I', '-X', 'utf8', '-c', script], {
      signal, windowsHide: true, timeout: 85_000, maxBuffer: 65536, encoding: 'utf8',
    }, (error, stdout) => {
      if (error || !stdout.trim()) reject(Error('telegram-note-transcription'))
      else resolve(stdout.trim())
    })
    child.stdin?.on('error', () => reject(Error('telegram-note-stream')))
    child.stdin?.end(audio)
  })
}
