import { describe, expect, it, vi } from 'vitest'
import type { SessionFace } from '@phoenix-ai/dsh-client-runtime/client'
import { readQuestionPreview } from '../src/client/image-preview.ts'

const id = 'sha256:' + 'a'.repeat(64)
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
function mockSession(extra: Record<string, unknown> = {}, data = png) {
  const readAttachment = vi.fn(async () => ({ ok: true, value: {
    attachment: { attachmentId: id, mediaType: 'image/png', bytes: data.length, width: 1, height: 1, ...extra }, data,
  } }))
  return { readAttachment, session: { readAttachment } as unknown as Pick<SessionFace, 'readAttachment'> }
}

describe('readQuestionPreview authenticated raster bytes', () => {
  it('uses the current session endpoint and the verified returned MIME', async () => {
    const h = mockSession()
    const blob = await readQuestionPreview(h.session, id)
    expect(h.readAttachment).toHaveBeenCalledExactlyOnceWith(id)
    expect(blob.type).toBe('image/png')
    expect(blob.size).toBe(png.length)
  })

  it('rejects a malformed ID without reading the session', async () => {
    const h = mockSession()
    await expect(readQuestionPreview(h.session, 'https://example.invalid/image')).rejects.toThrow()
    expect(h.readAttachment).not.toHaveBeenCalled()
  })

  it.each([
    { attachmentId: 'sha256:' + 'b'.repeat(64) },
    { mediaType: 'image/svg+xml' },
    { mediaType: 'image/gif' },
    { width: 2049 },
    { bytes: 2 * 1024 * 1024 + 1 },
    { bytes: png.length + 1 },
  ])('rejects wrong or unsafe provider metadata: %o', async (extra) => {
    const h = mockSession(extra)
    await expect(readQuestionPreview(h.session, id)).rejects.toThrow()
  })

  it('rejects raster-spoofing bytes and a failed authenticated retrieval', async () => {
    const h = mockSession({}, new TextEncoder().encode('<svg/>'))
    await expect(readQuestionPreview(h.session, id)).rejects.toThrow()
    const failed = { readAttachment: vi.fn(async () => ({ ok: false, error: { code: 'permission', message: 'denied' } })) }
    await expect(readQuestionPreview(failed as unknown as Pick<SessionFace, 'readAttachment'>, id)).rejects.toThrow()
  })
})
