/** OSRM local navigation. Coordinates are GeoJSON [longitude, latitude].
 * Explicit user interaction only; no third-party route fallback. */
export type NavigationPoint = readonly [number, number]
export type NavigationStep = { readonly text: string; readonly meters: number; readonly seconds: number }
export type NavigationRoute = {
  readonly meters: number; readonly seconds: number
  readonly coordinates: readonly NavigationPoint[]; readonly steps: readonly NavigationStep[]
}
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const point = (v: unknown): v is NavigationPoint => Array.isArray(v) && v.length === 2
  && typeof v[0] === 'number' && typeof v[1] === 'number' && Number.isFinite(v[0]) && Number.isFinite(v[1])
  && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 85
export const PHOENIX_ROUTE_ENDPOINT = 'http://127.0.0.1:17891'
const turns: Record<string, string> = {
  left: 'a la izquierda', right: 'a la derecha', straight: 'recto',
  'slight left': 'ligeramente a la izquierda', 'slight right': 'ligeramente a la derecha',
  'sharp left': 'pronunciadamente a la izquierda', 'sharp right': 'pronunciadamente a la derecha',
  uturn: 'en U',
}
function describeStep(m: Record<string, unknown>, street: string): string {
  const direction = typeof m.modifier === 'string' && Object.hasOwn(turns, m.modifier) ? turns[m.modifier] : ''
  const exit = typeof m.exit === 'number' && Number.isInteger(m.exit) && m.exit > 0 ? ' · salida ' + m.exit : ''
  const kind = m.type
  const instruction = kind === 'depart' ? 'Inicia el recorrido'
    : kind === 'arrive' ? 'Llegaste al destino'
    : kind === 'roundabout' || kind === 'rotary' ? 'Toma la rotonda' + exit
    : kind === 'exit roundabout' || kind === 'exit rotary' ? 'Sal de la rotonda' + exit
    : kind === 'merge' ? 'Incorpórate ' + direction
    : kind === 'on ramp' ? 'Toma la entrada ' + direction
    : kind === 'off ramp' ? 'Toma la salida ' + direction
    : kind === 'fork' ? 'Toma la bifurcación ' + direction
    : kind === 'continue' || kind === 'new name' || kind === 'notification' ? 'Continúa ' + direction
    : direction ? 'Gira ' + direction : 'Sigue la indicación del recorrido'
  return instruction.trim() + (street ? ' · ' + street : '')
}
export function parseNavigationRoute(data: unknown): NavigationRoute {
  if (!object(data) || data.code !== 'Ok' || !Array.isArray(data.routes) || !object(data.routes[0])) throw new Error('No se encontró una ruta vial válida.')
  const r = data.routes[0]
  if (!nonnegative(r.distance) || !nonnegative(r.duration) || !object(r.geometry)
    || !Array.isArray(r.geometry.coordinates) || r.geometry.coordinates.length < 2
    || r.geometry.coordinates.length > 150000 || !r.geometry.coordinates.every(point)
    || !Array.isArray(r.legs) || !r.legs.length || r.legs.length > 24) throw new Error('Respuesta incompleta del motor de rutas.')
  const steps: NavigationStep[] = []
  for (const leg of r.legs) {
    if (!object(leg) || !Array.isArray(leg.steps) || !leg.steps.length) throw new Error('No hay instrucciones verificables.')
    for (const s of leg.steps) {
      if (!object(s) || !object(s.maneuver) || typeof s.maneuver.type !== 'string'
        || !nonnegative(s.distance) || !nonnegative(s.duration) || steps.length >= 5000) throw new Error('Instrucciones inválidas.')
      const name = typeof s.name === 'string' ? s.name.slice(0, 180) : ''
      steps.push({ text: describeStep(s.maneuver, name), meters: s.distance, seconds: s.duration })
    }
  }
  return { meters: r.distance, seconds: r.duration, coordinates: r.geometry.coordinates, steps }
}
/** Retain the entire computed route; segment only for the native layer size contract. */
export function navigationSegments(points: readonly NavigationPoint[]): readonly (readonly NavigationPoint[])[] {
  const result: NavigationPoint[][] = []
  for (let i = 0; i < points.length - 1; i += 399) result.push(points.slice(i, i + 400))
  return result
}
export async function calculateLocalNavigation(points: readonly NavigationPoint[]): Promise<NavigationRoute> {
  if (points.length < 2 || points.length > 25 || !points.every(point)) throw new Error('Selecciona de 2 a 25 ubicaciones válidas.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const url = PHOENIX_ROUTE_ENDPOINT + '/route/v1/driving/' + points.map(p => p.join(',')).join(';') + '?overview=full&geometries=geojson&steps=true'
    const response = await fetch(url, { signal: controller.signal, redirect: 'error', credentials: 'omit', cache: 'no-store' })
    if (!response.ok) throw new Error('Motor local no disponible (HTTP ' + response.status + ').')
    const body = await response.text()
    if (body.length > 12_000_000) throw new Error('Respuesta de rutas demasiado grande.')
    return parseNavigationRoute(JSON.parse(body) as unknown)
  } finally { clearTimeout(timer) }
}
