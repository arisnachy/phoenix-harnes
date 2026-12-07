// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AvatarPanel, UserAvatar } from '../src/client/UserAvatar.tsx'
import type { AvatarSnapshot } from '../src/client/avatar-store.ts'

const mocks = vi.hoisted(() => ({
  readAvatar: vi.fn<() => Promise<AvatarSnapshot>>(),
  subscribeAvatar: vi.fn(),
  normalizeAvatar: vi.fn(),
  createFaceAvatar: vi.fn(),
  storeStyledAvatar: vi.fn(),
  activateAvatar: vi.fn(),
  deleteAvatar: vi.fn(),
  storeOriginalAvatar: vi.fn(),
  setAvatarReferenceEnabled: vi.fn(),
}))
vi.mock('../src/client/avatar-store.ts', () => mocks)

const empty: AvatarSnapshot = { mode: 'original', referenceEnabled: false }
const original = new Blob(['original'], { type: 'image/png' })
const styled = new Blob(['cropped'], { type: 'image/png' })
const createObjectURL = vi.fn((blob: Blob) => blob === original ? 'blob:original' : blob === styled ? 'blob:styled' : 'blob:new')
const revokeObjectURL = vi.fn()
const listeners = new Set<() => void>()

beforeEach(() => {
  vi.resetAllMocks()
  createObjectURL.mockImplementation(blob => blob === original ? 'blob:original' : blob === styled ? 'blob:styled' : 'blob:new')
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = createObjectURL
    static override revokeObjectURL = revokeObjectURL
  })
  mocks.readAvatar.mockResolvedValue(empty)
  mocks.subscribeAvatar.mockImplementation((handler: () => void) => {
    listeners.add(handler)
    return () => { listeners.delete(handler) }
  })
})

afterEach(() => {
  cleanup()
  listeners.clear()
  vi.unstubAllGlobals()
})

function notify() {
  for (const listener of listeners) listener()
}

describe('browser-local user avatar', () => {
  it('does not restore a deleted portrait when an older storage read completes late', async () => {
    const old = Promise.withResolvers<AvatarSnapshot>()
    mocks.readAvatar.mockReturnValueOnce(old.promise)
    const { container } = render(<UserAvatar />)
    await act(async () => { notify() })
    expect(container.querySelector('img')).toBeNull()
    await act(async () => { old.resolve({ ...empty, original }) })
    expect(container.querySelector('img')).toBeNull()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('ignores an obsolete error and revokes the visible styled crop after a current read fails', async () => {
    const old = Promise.withResolvers<AvatarSnapshot>()
    mocks.readAvatar.mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ ...empty, mode: 'styled', original, styled })
      .mockRejectedValueOnce(new Error('storage unavailable'))
    const { container } = render(<UserAvatar size={64} className="profile-avatar" />)
    await act(async () => { notify() })
    const avatar = container.querySelector<HTMLElement>('[data-user-avatar]')
    expect(avatar?.style.width).toBe('64px')
    expect(avatar?.classList.contains('profile-avatar')).toBe(true)
    expect(avatar?.querySelector('img')?.getAttribute('src')).toBe('blob:styled')
    await act(async () => { old.reject(new Error('stale error')) })
    expect(avatar?.querySelector('img')?.getAttribute('src')).toBe('blob:styled')
    await act(async () => { notify() })
    expect(avatar?.querySelector('img')).toBeNull()
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:styled')
  })

  it('rejects unsupported files and saves the selected local image without invoking a provider', async () => {
    const transform = vi.fn()
    const photo = new File(['new'], 'portrait.png', { type: 'image/png' })
    mocks.normalizeAvatar.mockResolvedValue(original)
    mocks.storeOriginalAvatar.mockImplementation(async () => {
      mocks.readAvatar.mockResolvedValue({ ...empty, original })
    })
    render(<AvatarPanel transformAvatar={transform} />)
    const input = screen.getByLabelText('Seleccionar una fotografía')
    fireEvent.change(input, { target: { files: [] } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.change(input, { target: { files: [new File(['not a photo'], 'test.txt', { type: 'text/plain' })] } })
    expect(screen.getByRole('alert').textContent).toContain('PNG, JPEG o WebP')
    fireEvent.change(input, { target: { files: [photo] } })
    expect(await screen.findByAltText('Vista previa de la fotografía')).toBeTruthy()
    fireEvent.change(screen.getByRole('slider', { name: 'Acercar' }), { target: { value: '1.5' } })
    fireEvent.change(screen.getByRole('slider', { name: 'Encuadre horizontal' }), { target: { value: '0.5' } })
    fireEvent.change(screen.getByRole('slider', { name: 'Encuadre vertical' }), { target: { value: '-0.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar foto' }))
    await waitFor(() => { expect(screen.getByRole('status').textContent).toMatch(/guardó en este dispositivo/) })
    expect(mocks.normalizeAvatar).toHaveBeenCalledExactlyOnceWith(photo, 1.5, 0.5, -0.5)
    expect(mocks.storeOriginalAvatar).toHaveBeenCalledExactlyOnceWith(original)
    expect(transform).not.toHaveBeenCalled()
    expect(mocks.setAvatarReferenceEnabled).not.toHaveBeenCalled()
  })
  it('requires the crop for the current zoom before saving a generated portrait', async () => {
    const full = new Blob(['generated'], { type: 'image/png' })
    const latestCrop = new Blob(['cropped after zoom'], { type: 'image/png' })
    const transform = vi.fn(async () => full)
    const zoomed = Promise.withResolvers<Blob>()
    mocks.readAvatar.mockResolvedValue({ ...empty, original })
    mocks.createFaceAvatar.mockResolvedValueOnce(styled).mockReturnValueOnce(zoomed.promise)
    mocks.storeStyledAvatar.mockImplementation(async () => {
      mocks.readAvatar.mockResolvedValue({ ...empty, mode: 'styled', original, styled: latestCrop, styledFull: full, styledStyle: 'cinematic' })
    })
    render(<AvatarPanel transformAvatar={transform} />)
    fireEvent.change(await screen.findByRole('combobox', { name: 'Estilo del avatar' }), { target: { value: 'cinematic' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generar retrato' }))
    expect(await screen.findByAltText('Recorte facial del avatar')).toBeTruthy()
    expect(transform).toHaveBeenCalledExactlyOnceWith(original, 'cinematic')
    expect(mocks.createFaceAvatar).toHaveBeenCalledWith(full, 1)
    const save = screen.getByRole('button', { name: 'Guardar retrato' })
    if (!(save instanceof HTMLButtonElement)) throw new Error('save is not a button')
    expect(save.disabled).toBe(false)
    fireEvent.change(screen.getByRole('slider', { name: 'Acercar rostro para el avatar' }), { target: { value: '1.2' } })
    expect(save.disabled).toBe(true)
    expect(mocks.createFaceAvatar).toHaveBeenCalledWith(full, 1.2)
    fireEvent.click(save)
    expect(mocks.storeStyledAvatar).not.toHaveBeenCalled()
    await act(async () => { zoomed.resolve(latestCrop) })
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    const saved = await screen.findByAltText('Retrato guardado')
    expect(saved).toBeTruthy()
    expect(mocks.storeStyledAvatar).toHaveBeenCalledExactlyOnceWith(latestCrop, full, 'cinematic')
  })

  it('only changes reference consent on explicit input and can switch or delete local portraits', async () => {
    const transform = vi.fn()
    let state: AvatarSnapshot = { ...empty, original, styled, styledFull: styled, styledStyle: 'comic' }
    mocks.readAvatar.mockImplementation(async () => state)
    mocks.activateAvatar.mockImplementation(async (mode: AvatarSnapshot['mode']) => { state = { ...state, mode } })
    mocks.setAvatarReferenceEnabled.mockImplementation(async (referenceEnabled: boolean) => { state = { ...state, referenceEnabled } })
    mocks.deleteAvatar.mockImplementation(async () => {
      state = empty
      notify()
    })
    const { container } = render(<AvatarPanel transformAvatar={transform} />)
    await screen.findByText('Tu fotografía original')
    const reference = screen.getByRole('checkbox', { name: /Usar mi rostro como referencia/u })
    expect(reference).not.toHaveProperty('checked', true)
    expect(mocks.setAvatarReferenceEnabled).not.toHaveBeenCalled()
    fireEvent.click(reference)
    await waitFor(() => { expect(reference).toHaveProperty('checked', true) })
    expect(mocks.setAvatarReferenceEnabled).toHaveBeenLastCalledWith(true)
    fireEvent.click(reference)
    await waitFor(() => { expect(reference).toHaveProperty('checked', false) })
    expect(mocks.setAvatarReferenceEnabled).toHaveBeenLastCalledWith(false)

    fireEvent.click(screen.getByRole('button', { name: 'Usar retrato' }))
    expect(await screen.findByText('Tu retrato PHOENIX')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Volver a mi foto real' }))
    expect(await screen.findByText('Tu fotografía original')).toBeTruthy()
    expect(mocks.activateAvatar.mock.calls).toEqual([['styled'], ['original']])

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar foto' }))
    expect(await screen.findByText('Sin foto personal')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByAltText('Retrato guardado')).toBeNull()
    expect(container.querySelector('[data-user-avatar] img')).toBeNull()
    expect(mocks.deleteAvatar).toHaveBeenCalledOnce()
    expect(transform).not.toHaveBeenCalled()
  })

})
