import { detectInstalledQwenVoice } from '../src/qwen.ts'
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createKokoroTextToSpeechProvider,
  detectInstalledKokoro,
  createLocalSpeechToTextProvider,
  createNaturalTextToSpeechProvider,
  createSystemTextToSpeechProvider,
  naturalVoiceStyle,
  semanticSpeechChunks,
  type VoiceCommandRunner,
} from '../src/index.ts'

describe('natural voice planning', () => {
  it('splits long speech at semantic boundaries instead of arbitrary character offsets', () => {
    const chunks = semanticSpeechChunks(
      'Encontré el problema. El worker está activo, pero no está consumiendo la cola. Ahora puedo corregirlo sin bloquear Phoenix.',
      58,
    )
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join(' ')).toContain('Encontré el problema.')
    expect(chunks.every(chunk => chunk.length <= 58)).toBe(true)
  })

  it('derives expressive hints without a second model request', () => {
    expect(naturalVoiceStyle('¿Quieres que lo aplique ahora?')).toMatchObject({
      pace: 'conversational',
      interrogative: true,
    })
    expect(naturalVoiceStyle('¡Alerta urgente!')).toMatchObject({
      pace: 'brisk',
    })
  })

  it('distinguishes celebration and comfort from urgent alerts', () => {
    expect(naturalVoiceStyle('¡Qué alegría verte!')).toMatchObject({ pace: 'conversational', warmth: 0.86 })
    expect(naturalVoiceStyle('Lo siento mucho.')).toMatchObject({ pace: 'calm' })
  })

  it('cancels speech while a cold daemon is still starting', async () => {
    const provider = createNaturalTextToSpeechProvider({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'] })
    const controller = new AbortController()
    try {
      const pending = provider.speak({ text: 'Hola', signal: controller.signal } as Parameters<typeof provider.speak>[0])
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    } finally { provider.close() }
  }, 3000)

  it('keeps the natural engine optional but gives it highest local priority when configured', () => {
    expect(createNaturalTextToSpeechProvider({}).available()).toBe(false)
    const provider = createNaturalTextToSpeechProvider({ command: 'python', args: ['natural.py'] })
    expect(provider.available()).toBe(true)
    expect(provider.id).toBe('phoenix-natural')
    expect(provider.priority).toBeGreaterThan(100)
    provider.close()
  })
})

describe('local voice providers', () => {
  it('activates the bundled Windows voice only after installation is complete', () => {
    const base = mkdtempSync(join(tmpdir(), 'phoenix-kokoro-'))
    const home = join(base, 'Phoenix', 'voice', 'kokoro')
    const required = [
      join(home, '.ready'),
      join(home, '.venv', 'Scripts', 'python.exe'),
      join(home, 'kokoro-daemon.py'),
      join(home, 'kokoro-v1.0.onnx'),
      join(home, 'voices-v1.0.bin'),
    ]
    try {
      expect(detectInstalledKokoro(base, 'win32')).toBeUndefined()
      for (const file of required) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, 'fixture')
      }
      expect(detectInstalledKokoro(base, 'win32')).toEqual({
        command: required[1],
        args: [required[2]],
      })
      expect(detectInstalledKokoro(base, 'linux')).toBeUndefined()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('keeps Kokoro optional and sends only normalized text to its configured command', async () => {
    const run = vi.fn<VoiceCommandRunner>(() => Promise.resolve({ stdout: '', stderr: '', exitCode: 0 }))
    const provider = createKokoroTextToSpeechProvider({ command: 'python', args: ['kokoro-cli.py'], run })
    expect(provider.available()).toBe(true)
    await provider.speak({ text: 'Una misión lista.', language: 'es-DO' })
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ command: 'python', stdin: 'Una misión lista.' }))
  })

  it('uses the configured local STT command and returns its transcript', async () => {
    const run = vi.fn<VoiceCommandRunner>(() => Promise.resolve({ stdout: 'hola Phoenix\n', stderr: '', exitCode: 0 }))
    const provider = createLocalSpeechToTextProvider({ command: 'whisper', args: ['--stdin'], run })
    await expect(provider.transcribe({ audio: new Uint8Array([1, 2]), mimeType: 'audio/wav', language: 'es' }))
      .resolves.toMatchObject({ text: 'hola Phoenix' })
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ stdin: new Uint8Array([1, 2]) }))
  })

  it('provides a system TTS command without shell interpolation', async () => {
    const run = vi.fn<VoiceCommandRunner>(() => Promise.resolve({ stdout: '', stderr: '', exitCode: 0 }))
    const provider = createSystemTextToSpeechProvider({ platform: 'win32', run })
    await provider.speak({ text: 'Texto seguro; no se ejecuta como código.', language: 'es-DO' })
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      command: 'powershell.exe',
      stdin: JSON.stringify({
        text: 'Texto seguro; no se ejecuta como código.',
        language: 'es-DO',
      }),
    }))
    expect(run.mock.calls[0]?.[0].args.join(' ')).toContain('GetInstalledVoices')
    expect(run.mock.calls[0]?.[0].args.join(' ')).toContain('-NoProfile')
  })
})

it('only discovers the local Qwen VoiceDesign runtime when explicitly selected and complete', () => {
  const root = join(tmpdir(), 'qwen-voice-test')
  const marker = join(root, 'qwen-voice-root.txt')
  const model = join(root, 'models', 'qwen-talker-1.7b-voicedesign-Q8_0.gguf')
  const codec = join(root, 'models', 'qwen-tokenizer-12hz-Q8_0.gguf')
  const binary = join(root, 'qwen-tts.exe')
  const files = new Set([model, codec, binary])
  const deps = { home: root, platform: 'win32' as const, exists: (v: string) => files.has(v),
    read: (v: string) => v === marker && files.has(v) ? root : undefined }
  expect(detectInstalledQwenVoice(deps)).toBeUndefined()
  files.add(marker)
  expect(detectInstalledQwenVoice(deps)?.args.at(-1)).toBe(root)
  files.delete(codec)
  expect(detectInstalledQwenVoice(deps)).toBeUndefined()
})
