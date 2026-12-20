import type { GenerateOptions } from '@phoenix-ai/dsh-llm'

export const qwenName = 'Qwen-Image-2.1-Turbo Q5_K_S'
export const hybridName = 'MiniMax H3 híbrido FL2VA/Ref2VA INT8'
export const baseName = 'MiniMax H3 FL2VA INT8'

interface Inventory {
  qwenImagePreferred?(): boolean
  qwenImageTrialStatus?(): string
  hybridVideoAvailable?(): boolean
  localH3Configured?(): boolean
}

/**
 * Resolve at request time so model changes and late host registration are reflected.
 * @param host - Current host inventory.
 * @returns Routing facts without paths, credentials or unsupported execution claims.
 */
export function mediaRoute(host: Inventory | undefined) {
  const hybrid = host?.hybridVideoAvailable?.() === true
  const videoReady = host?.localH3Configured?.() === true
  return {
    image: host?.qwenImagePreferred?.() ? qwenName : null,
    imageReady: host?.qwenImageTrialStatus?.() === 'archivos_presentes',
    video: hybrid ? hybridName : videoReady ? baseName : null,
    videoReady,
  }
}

/**
 * Supply verified routing facts before context fitting for relevant local turns only.
 * @param options - Unmodified request.
 * @param resolve - Lazy host snapshot.
 * @returns Request with authoritative, read-only media routing guidance.
 */
export function withMediaRoute(options: GenerateOptions, resolve?: () => ReturnType<typeof mediaRoute>): GenerateOptions {
  if (!resolve || options.provider !== 'phoenix-local') return options
  const message = options.messages.findLast(m => m.role === 'user' && m.source.kind === 'user')
  const text = message?.content.filter(b => b.type === 'text').map(b => b.text).join(' ') ?? ''
  const query = text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  const visual =
    /\b(?:imagen(?:es)?|imagne|iamgen|images?|fotos?|videos?|clips?|peliculas?|minima[xz]|heygen|flux|iamage|series?|episodios?)\b/u
  if (!visual.test(query)) {
    return options
  }
  const route = resolve()
  const facts = [
    route.image && 'Imagen: ' + route.image + ' (image_generation, backend=qwen-image). Archivos presentes: ' + route.imageReady,
    route.video && 'Video: ' + route.video + ' (local_video_generation). Archivos presentes: ' + route.videoReady,
  ].filter(Boolean)
  if (!facts.length) return options
  const production = route.video && /\b(?:videos?|clips?|peliculas?|series?|episodios?)\b/u.test(query)
    ? 'Para video largo, conserva seriesId, episode y cast. Planifica guion, voces, tomas de hasta 15 s, continuidad y montaje final.'
    : ''
  const system = [options.system, production,
    production && 'Para voz en MiniMax híbrido, pasa dialogue con el texto exacto en español por toma, y cadena vacía para silencio.',
    'PHOENIX · Preferencias actuales del Host. Tienen prioridad sobre el historial y catálogos.',
    ...facts, 'Usa estos motores primero. Si fallan, informa y pide permiso antes de cambiar de proveedor.',
    'Al identificar generadores, distingue modelos locales de conectores MCP. Confirma generación solo con recibo.'].filter(Boolean).join('\n')
  return { ...options, system }
}
