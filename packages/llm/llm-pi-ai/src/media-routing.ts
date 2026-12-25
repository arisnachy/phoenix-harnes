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
    /\b(?:imagen(?:es)?|imag(?:ne|es?)|iamgen|fotos?|videos?|clips?|peliculas?|minima[xz]|heygen|flux|iamage|series?|episodios?)\b/u
  if (!visual.test(query) && !/\bcapitulos?\b/u.test(query)) {
    return options
  }
  const route = resolve()
  const facts = [
    route.image && 'Imagen: ' + route.image + ' (image_generation, backend=qwen-image). Archivos presentes: ' + route.imageReady,
    route.video && 'Video: ' + route.video + ' (local_video_generation). Archivos presentes: ' + route.videoReady,
  ].filter(Boolean)
  if (!facts.length) return options
  const production = route.video && /\b(?:videos?|clips?|peliculas?|series?|episodios?|capitulos?)\b/u.test(query)
    ? 'Para video largo, conserva seriesId, episode y cast. Planifica guion, voces, tomas de hasta 15 s, continuidad y montaje final.'
    : ''
  const system = [options.system, production,
    production && 'Si es un video suelto, omite seriesId, episode, cast y characters aunque tenga varias tomas. Describe el reparto en imagePrompt y scenes.',
    production && 'Para continuar consulta local_video_status(seriesId). Reanuda con resume=true, seriesId y episode si sigue pendiente.',
    production && 'Si piden programar, conserva serie, episodio y espacio en la tarea. Verifica el estado antes de repetir una toma.',
    production && 'MiniMax H3 genera voz, efectos, ambiente y música. Usa nativeAudio y una frase literal en dialogue por toma.',
    production && 'Planifica cada toma con posiciones, mirada, cámara, utilería, extras y voces. '
      + 'Usa [cast: nombres visibles] y [anchor: instante inicial] antes de la acción. '
      + 'Para movimientos entre tomas, copia [state-out: estado] como [state-in: estado] en la siguiente. '
      + 'Un corte de cámara conserva el estado. Para una elipsis usa [scene change] [transition: motivo]. '
      + 'Cada cruce ocurre una vez. Mantén el diálogo literal solo en dialogue.',
    production && 'En scenes usa como máximo una marca [speaker: Nombre] por toma. Para silencio, sin marca y con dialogue vacío.',
    production && 'Si el estado devuelve blockedShot y cero tomas verificadas, corrige con repairShots en el mismo episodio; no abras otro capítulo ni reenvíes el mismo plan fallido.',
    'PHOENIX · Preferencias actuales del Host. Tienen prioridad sobre el historial y catálogos.',
    ...facts, 'Usa estos motores primero. Si fallan, informa y pide permiso antes de cambiar de proveedor.',
    'Al identificar generadores, distingue modelos locales de conectores MCP. Confirma generación solo con recibo.'].filter(Boolean).join('\n')
  return { ...options, system }
}
