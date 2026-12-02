import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseAudioDescriptor, parseAudioCapture, retryDesktopStatus, transcribeApprovedAudioFile, trustedAudioCapturePath } from '../src/audio-windows.ts'

describe('PHOENIX Universal Ear trust boundary', () => {
  it('recovers a transient read-only bridge failure with bounded retries', async () => {
    const attempt = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'ENOENT' }))
      .mockResolvedValueOnce('native-receipt')
    const pause = vi.fn(async (_ms: number) => {})
    await expect(retryDesktopStatus('phoenix.senses.status', attempt, pause)).resolves.toBe('native-receipt')
    expect(attempt).toHaveBeenCalledTimes(2)
    expect(pause).toHaveBeenCalledWith(150)
  })
  it('never repeats capture or invalid native contracts and bounds offline probes', async () => {
    const pause = vi.fn(async (_ms: number) => {})
    const offline = vi.fn(async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }) })
    await expect(retryDesktopStatus('phoenix.audio.capture', offline, pause)).rejects.toThrow('offline')
    expect(offline).toHaveBeenCalledTimes(1)
    offline.mockClear()
    await expect(retryDesktopStatus('phoenix.audio.status', offline, pause)).rejects.toThrow('offline')
    expect(offline).toHaveBeenCalledTimes(3)
    const invalid = vi.fn(async () => { throw new Error('AUDIO_PIPE_DESCRIPTOR_INVALID') })
    await expect(retryDesktopStatus('phoenix.senses.status', invalid, pause)).rejects.toThrow('INVALID')
    expect(invalid).toHaveBeenCalledTimes(1)
  })
  it('accepts only the current-user native descriptor schema', () => {
    expect(parseAudioDescriptor(JSON.stringify({ schema: 1, pipeName: 'PhoenixDesktop.Browser.01234abc' })))
      .toBe('PhoenixDesktop.Browser.01234abc')
    expect(() => parseAudioDescriptor('{"schema":1,"pipeName":"other"}')).toThrow(/INVALID/)
    expect(() => parseAudioDescriptor('{"schema":2,"pipeName":"PhoenixDesktop.Browser.xyz"}')).toThrow(/INVALID/)
  })
  it('fails closed when a file is outside authorized directories', async () => {
    const root = join(tmpdir(), 'phoenix-audio-test-' + randomUUID())
    const approved = join(root, 'approved')
    const elsewhere = join(root, 'elsewhere')
    await mkdir(approved, { recursive: true })
    await mkdir(elsewhere)
    const outside = join(elsewhere, 'voice.wav')
    await writeFile(outside, Buffer.alloc(1024))
    vi.stubEnv('PHOENIX_AUDIO_ALLOWED_DIRS', approved)
    try {
      await expect(transcribeApprovedAudioFile(outside)).rejects.toThrow(/DIRECTORY_NOT_AUTHORIZED/)
      await expect(transcribeApprovedAudioFile('https://example.test/audio.wav')).rejects.toThrow(/PATH_INVALID/)
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a forged capture path before cleanup can touch an unrelated file', async () => {
    const privateRoot = join(tmpdir(), 'phoenix-audio-captures')
    const outside = join(tmpdir(), 'phoenix-audio-test-' + randomUUID())
    const fileName = 'audio-' + randomUUID().replaceAll('-', '') + '.wav'
    const foreignFile = join(outside, fileName)
    const approvedFile = join(privateRoot, fileName)
    await mkdir(privateRoot, { recursive: true })
    await mkdir(outside)
    await writeFile(foreignFile, Buffer.alloc(600))
    await writeFile(approvedFile, Buffer.alloc(600))
    try {
      await expect(trustedAudioCapturePath(foreignFile)).rejects.toThrow(/AUDIO_CAPTURE_PATH_UNTRUSTED/)
      await expect(trustedAudioCapturePath(approvedFile)).resolves.toBe(await realpath(approvedFile))
      // An invalid receipt must never result in deletion of this unrelated file.
      await expect(realpath(foreignFile)).resolves.toBeTruthy()
    } finally {
      await rm(foreignFile, { force: true })
      await rm(approvedFile, { force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('rejects forged audio receipts and cross-session substitutions', () => {
    const data = {
      status: 'captured', source: 'windows-output-loopback', file: 'C:\\Temp\\audio-12345678901234567890123456789012.wav',
      bytes: 1024, seconds: 8, sessionId: 'agent-kira', device: 'Speakers',
    }
    expect(() => parseAudioCapture(JSON.stringify({ ...data, sessionId: 'other' }), 'agent-kira', 8)).toThrow(/INVALID/)
    expect(() => parseAudioCapture(JSON.stringify({ ...data, seconds: 60 }), 'agent-kira', 8)).toThrow(/INVALID/)
    expect(() => parseAudioCapture(JSON.stringify({ ...data, file: 'C:\\Temp\\evil.wav' }), 'agent-kira', 8)).toThrow(/INVALID/)
    expect(() => parseAudioCapture(JSON.stringify({ ...data, source: 'windows-microphone' }), 'agent-kira', 8, 'output'))
      .toThrow(/INVALID/)
    expect(() => parseAudioCapture(JSON.stringify({ ...data, source: 'windows-output-loopback' }), 'agent-kira', 8, 'microphone'))
      .toThrow(/INVALID/)
  })
})
