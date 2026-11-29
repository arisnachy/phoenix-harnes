/** Browser image-edit client. Carries only a normalized original photograph through the trusted Host RPC. */
interface AvatarRpc {
  call(channel: string, endpoint: string, payload: unknown): Promise<
    { ok: true; value: unknown } | { ok: false; error: { message: string } }
  >
}
export type AvatarArtStyle = 'cinematic' | 'comic'
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_RESULT_BYTES = 15 * 1024 * 1024

/** Request a real Codex-backed image edit without exporting credentials to the browser. */
export async function transformAvatarThroughCodex(original: Blob, rpc: AvatarRpc, style: AvatarArtStyle = 'cinematic'): Promise<Blob> {
  if (original.type !== 'image/webp' || original.size === 0 || original.size > MAX_IMAGE_BYTES) {
    throw new Error('Primero guarda una foto de perfil válida.')
  }
  const bytes = new Uint8Array(await original.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768))
  }
  const response = await rpc.call('/avatar', style === 'comic' ? 'transform-comic' : 'transform', { image: btoa(binary), ...(style === 'comic' ? { style } : {}) })
  if (!response.ok) throw new Error(response.error.message)
  const result = response.value
  if (typeof result !== 'object' || result === null || !('provider' in result)
    || result.provider !== 'codex' || !('image' in result) || typeof result.image !== 'string'
    || !('mediaType' in result) || typeof result.mediaType !== 'string') {
    throw new Error('Codex no devolvió una imagen verificable.')
  }
  if (style === 'comic' && (!('style' in result) || result.style !== 'comic')) {
    throw new Error('El servidor no confirmó el estilo cómic. Actualiza PHOENIX y vuelve a intentarlo.')
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(result.mediaType)) {
    throw new Error('Codex devolvió un formato de imagen no admitido.')
  }
  if (result.image.length > Math.ceil(MAX_RESULT_BYTES * 4 / 3) + 4
    || !/^[a-zA-Z0-9+/]+={0,2}$/u.test(result.image)) {
    throw new Error('Codex devolvió una imagen demasiado grande o inválida.')
  }
  const raw = atob(result.image)
  const decoded = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index++) decoded[index] = raw.charCodeAt(index)
  // Retain the complete composition. The profile creates a separate face-only avatar.
  const signature = decoded[0] === 137 && decoded[1] === 80 && decoded[2] === 78 && decoded[3] === 71
    || decoded[0] === 0xff && decoded[1] === 0xd8 && decoded[2] === 0xff
    || decoded[0] === 82 && decoded[1] === 73 && decoded[2] === 70 && decoded[3] === 70
      && decoded[8] === 87 && decoded[9] === 69 && decoded[10] === 66 && decoded[11] === 80
  if (!signature) throw new Error('Codex no devolvió una imagen válida.')
  return new Blob([decoded], { type: result.mediaType })
}
