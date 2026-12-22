import type { GenerateOptions } from '@phoenix-ai/dsh-llm'

export const qwenName = 'Qwen-Image-2.1-Turbo Q5_K_S'
export const hybridName = 'MiniMax H3 híbrido FL2VA/Ref2VA INT8'
export const baseName = 'MiniMax H3 FL2VA INT8'
const singularityName = 'MiniMax H3 SingularityV3 TurboFusion 8'

const videoWords = /\b(?:videos?|clips?|cortos?|cortometrajes?|peliculas?|series?|episodios?|capitulos?|anime)\b/u
const videoInquiry = /^\s*[¿¡]?(?:como (?:se )?genera|que modelo|cuanto tarda)\b/u
const videoAction = /\b(?:haz(?:me)?|hagas|crea(?:me)?|genera(?:me)?|renderiza|produce|monta|continua|reanuda(?:lo)?|retoma)\b/u

const localDirectorGuide = [
  'DIRECTOR LOCAL: entiende el pedido normal; no le pidas JSON. Prepara guion y beats antes de cámaras: una acción concreta por toma.',
  'Continuidad: registra entrada/salida, dirección, poses, personajes, objetos, puertas, estilo e iluminación. '
    + 'Para objetos críticos usa ficha/recorte real: fija geometría, posición, estado y cambios previstos en el tiempo. '
    + 'Un corte de cámara no reinicia el mundo; marca el cambio de escena o elipsis deliberados.',
  'Reusa referencias reales aprobadas: plano de grupo/escenario y retrato del hablante si el Host admite ambos. '
    + 'No reemplaces por texto ni inventes acceso. Usa una frase literal en dialogue por toma y [speaker: Nombre] en scenes sin duplicar texto.',
  'Para silencio, dialogue vacío y sin marca de hablante. En nativeAudio separa voz, ambiente y música; '
    + 'anota efectos sincronizados con su acción. Evita voces extra, música vocal y cortar una frase.',
  'El Host selecciona y confirma lo que puede ejecutar. Como referencia, solo si el Host confirma pinned22 aprobado: '
    + '158 fotogramas crudos a 24 fps, base sin solape y 22 recortados al continuar desde el latente aceptado.',
  'No recortes intermedios que rompan el latente; aproxima la duración del usuario o recorta solo la toma final si conserva el habla. '
    + 'No inventes relojes: el Host valida fotogramas, muestras y cortes antes de aceptar.',
  'Renderiza un candidato; libera MiniMax y restaura el modelo visual local antes de inspeccionar fotogramas reales: '
    + 'imagen, objetos, identidad y continuidad. Verifica frase, voz, labios y reloj AV antes de aceptar.',
  'ASR no certifica la imagen. Si falta inspección local, no afirmes aprobado: reporta el candidato sin certificar, no lo uses de predecesor. '
    + 'Reencuadra o repite solo la toma fallida con intentos acotados; reanuda desde el último recibo aceptado.',
]

interface Inventory {
  qwenImagePreferred?(): boolean
  qwenImageTrialStatus?(): string
  hybridVideoAvailable?(): boolean
  localH3Configured?(): boolean
  videoModelProfile?(): string | undefined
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
    video: host?.videoModelProfile?.() === 'singularity-v3-turbofusion8'
      ? singularityName : hybrid ? hybridName : videoReady ? baseName : null,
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
  if (!visual.test(query) && !videoWords.test(query)) {
    return options
  }
  const route = resolve()
  const facts = [
    route.image && 'Imagen: ' + route.image + ' (image_generation, backend=qwen-image). Archivos presentes: ' + route.imageReady,
    route.video && 'Video: ' + route.video + ' (local_video_generation). Archivos presentes: ' + route.videoReady,
  ].filter(Boolean)
  if (!facts.length) return options
  const production = route.video && route.videoReady && videoWords.test(query) && videoAction.test(query) && !videoInquiry.test(query)
  const system = [options.system, ...(production ? localDirectorGuide : []),
    production && 'Si es un video suelto, omite seriesId, episode, cast y characters aunque tenga varias tomas. Describe el reparto en imagePrompt y scenes.',
    production && 'Para una serie conserva seriesId y episode. Para seguir consulta local_video_status(seriesId) y reanuda con '
      + 'resume=true, seriesId y episode si sigue pendiente.',
    production && 'Si piden programar, conserva serie, episodio y espacio en la tarea. Verifica el estado antes de repetir una toma.',
    production && 'Prueba primero la recuperación automática. Usa repairShots solo si el Host lo pide y aún no hay tomas verificadas; '
      + 'no abras otro capítulo.',
    'PHOENIX · Preferencias actuales del Host. Tienen prioridad sobre el historial y catálogos.',
    ...facts, 'Usa estos motores primero. Si fallan, informa y pide permiso antes de cambiar de proveedor.',
    'Al identificar generadores, distingue modelos locales de conectores MCP. Confirma generación solo con recibo.'].filter(Boolean).join('\n')
  return { ...options, system }
}
