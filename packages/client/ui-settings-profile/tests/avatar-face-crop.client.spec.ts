import { describe, expect, it, vi } from 'vitest'
import { faceAvatarCrop, normalizeAvatar } from '../src/client/avatar-store.ts'

describe('Kira profile face-only crop', () => {
  it('focuses on the upper-center face rather than a full square scene', () => {
    const crop = faceAvatarCrop(1024, 1024)
    expect(crop.side).toBeLessThan(650)
    expect(crop.x).toBeGreaterThan(150)
    expect(crop.y).toBeGreaterThan(0)
  })

  it('centers and enlarges the detected face while staying inside the raster', () => {
    const area = faceAvatarCrop(1536, 1024, { x: 1180, y: 50, width: 250, height: 310 })
    expect(area.side).toBeLessThan(1024)
    expect(area.x + area.side).toBeLessThanOrEqual(1536)
    expect(area.y).toBeGreaterThanOrEqual(0)
    const center = area.x + area.side / 2
    expect(center).toBeGreaterThan(1100)
  })

  it('handles unusual aspect ratios and invalid zoom values without negative bounds', () => {
    const area = faceAvatarCrop(768, 1536, undefined, Number.NaN)
    expect(Number.isFinite(area.side)).toBe(true)
    expect(area.x).toBeGreaterThanOrEqual(0)
    expect(area.y).toBeGreaterThanOrEqual(0)
    expect(area.x + area.side).toBeLessThanOrEqual(768)
    expect(area.y + area.side).toBeLessThanOrEqual(1536)
  })
})

describe('portrait upload quality', () => {
  it('resamples the chosen crop at high quality and stores it losslessly', async () => {
    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
    const input = new Blob([bytes], { type: 'image/png' })
    const output = new Blob([bytes], { type: 'image/png' })
    const bitmap = { width: 1600, height: 1200, close: vi.fn() }
    const context = { imageSmoothingEnabled: false, imageSmoothingQuality: 'low', drawImage: vi.fn() }
    const canvas = {
      width: 0, height: 0,
      getContext: vi.fn(() => context),
      toBlob: vi.fn((callback: (blob: Blob) => void) => { callback(output) }),
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) })
    try {
      expect(await normalizeAvatar(input, 2, 0.5, -0.5)).toBe(output)
      expect([canvas.width, canvas.height]).toEqual([768, 768])
      expect(context.imageSmoothingEnabled).toBe(true)
      expect(context.imageSmoothingQuality).toBe('high')
      expect(context.drawImage).toHaveBeenCalledWith(bitmap, 750, 150, 600, 600, 0, 0, 768, 768)
      expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png')
      expect(bitmap.close).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals() }
  })
})
