export type Facing = 'north' | 'south' | 'east' | 'west'
export type Point = readonly [x: number, y: number]
export interface Staging {
  readonly position: Point
  readonly facing: Facing
  readonly pose: string
}
export interface ActorContinuity {
  readonly id: string
  readonly start?: Staging
  readonly end?: Staging
  readonly enters?: string
  readonly exits?: string
  readonly motion: Facing | 'still'
}
export interface StaticPropContinuity {
  readonly id: string
  readonly start: Point
  readonly end: Point
}
export interface ShotContinuity {
  /** An event can span a setup, action and reaction without replaying the action. */
  readonly beat: string
  readonly phase: 'setup' | 'action' | 'reaction'
  readonly action: string
  readonly location: string
  readonly orientation: Facing
  readonly camera: { readonly position: Point; readonly facing: Facing; readonly framing: string }
  readonly join: 'continuous' | 'cut' | 'scene-change'
  /** Identities in frame only. Actors below represent the physical space. */
  readonly visible: readonly string[]
  readonly actors: readonly ActorContinuity[]
  readonly props: readonly StaticPropContinuity[]
  readonly dialogue?: { readonly speaker: string; readonly literal: string; readonly voice: string; readonly offscreen?: true }
}
export interface ContinuityCast {
  readonly id: string
  readonly voice: string
}

/** A deterministic preflight of the shot plan, not an evaluation of rendered pixels. */
export function checkShotContinuity(shots: readonly ShotContinuity[], cast: readonly ContinuityCast[]): void {
  const voices = new Map(cast.map(actor => [actor.id, actor.voice]))
  const lastPhaseByBeat = new Map<string, number>()
  const actionsByBeat = new Map<string, Set<string>>()
  const phases = ['setup', 'action', 'reaction'] as const
  const cardinals: readonly Facing[] = ['north', 'south', 'east', 'west']
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/[\p{P}\s]+/gu, ' ').trim()
  const equal = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1]
  const validPoint = (p: Point) => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n))
  const validStaging = (s: Staging) => validPoint(s.position) && cardinals.includes(s.facing) && !!s.pose.trim()
  const staticByPlace = new Map<string, Point>()
  if (!shots.length || voices.size !== cast.length) throw Error('Plan de continuidad vacío o reparto duplicado.')
  for (const [i, shot] of shots.entries()) {
    const fail = (detail: string): never => { throw Error('Continuidad toma ' + (i + 1) + ': ' + detail) }
    const beat = normalize(shot.beat), action = normalize(shot.action)
    const phase = phases.indexOf(shot.phase)
    const priorPhase = lastPhaseByBeat.get(beat)
    const priorActions = actionsByBeat.get(beat) ?? new Set<string>()
    if (!beat || !action || phase < 0 || priorActions.has(action)
      || (priorPhase !== undefined && (phase < priorPhase || (phase === 1 && priorPhase === 1)))) {
      fail('acción repetida o fase fuera de orden; no repitas un evento ya realizado.')
    }
    lastPhaseByBeat.set(beat, phase)
    priorActions.add(action); actionsByBeat.set(beat, priorActions)
    if (!shot.location.trim() || !cardinals.includes(shot.orientation) || !cardinals.includes(shot.camera.facing)
      || !validPoint(shot.camera.position) || !shot.camera.framing.trim()) fail('espacio o cámara sin definir.')
    if (shot.join !== 'cut' && shot.join !== 'continuous' && shot.join !== 'scene-change') fail('define continuidad, corte de cámara o cambio de escena.')
    const actorIds = new Set<string>()
    for (const actor of shot.actors) {
      if (actorIds.has(actor.id) || !voices.has(actor.id)) fail('identidad de personaje ausente o repetida: ' + actor.id)
      actorIds.add(actor.id)
      if ((!actor.start && !actor.end) || (actor.start && !validStaging(actor.start)) || (actor.end && !validStaging(actor.end))
        || !actor.start !== !!actor.enters?.trim() || !actor.end !== !!actor.exits?.trim()) {
        fail('declara pose/posición y puerta de entrada o salida: ' + actor.id)
      }
      if (actor.motion !== 'still' && !cardinals.includes(actor.motion)) fail('movimiento inválido: ' + actor.id)
      if (actor.start && actor.end) {
        const [x, y] = actor.start.position, [ex, ey] = actor.end.position
        const matches = { still: x === ex && y === ey, east: ex > x, west: ex < x, north: ey > y, south: ey < y }
        if (!matches[actor.motion]) fail('dirección y recorrido no coinciden: ' + actor.id)
      }
    }
    const visible = new Set(shot.visible)
    if (visible.size !== shot.visible.length || shot.visible.some(id => !actorIds.has(id))) fail('personaje en cuadro sin estado físico.')
    if (shot.dialogue && (!shot.dialogue.literal.trim() || !actorIds.has(shot.dialogue.speaker)
      || visible.has(shot.dialogue.speaker) === (shot.dialogue.offscreen === true)
      || voices.get(shot.dialogue.speaker) !== shot.dialogue.voice)) fail('diálogo sin hablante identificado o voz aprobada.')

    const props = new Set<string>()
    for (const prop of shot.props) {
      const key = JSON.stringify([shot.location, prop.id])
      const initial = staticByPlace.get(key)
      if (!prop.id.trim() || props.has(prop.id) || !validPoint(prop.start) || !validPoint(prop.end)
        || !equal(prop.start, prop.end) || (initial && !equal(initial, prop.start))) fail('objeto estático desplazado: ' + prop.id)
      staticByPlace.set(key, prop.start); props.add(prop.id)
    }
    const previous = shots[i - 1]
    if (!previous || shot.join === 'scene-change') continue
    if (previous.location !== shot.location || previous.orientation !== shot.orientation) {
      fail('cambio de ubicación/orientación sin cambio de escena explícito.')
    }
    for (const actor of shot.actors) {
      const prior = previous.actors.find(item => item.id === actor.id)
      if (prior?.end && (!actor.start || !equal(prior.end.position, actor.start.position)
        || prior.end.facing !== actor.start.facing || normalize(prior.end.pose) !== normalize(actor.start.pose))) {
        fail('pose, posición u orientación no coinciden con la salida anterior: ' + actor.id)
      }
      if (!prior?.end && actor.start) fail('aparece un personaje sin entrada declarada: ' + actor.id)
      if (prior?.exits && actor.enters && prior.exits !== actor.enters) fail('puertas de salida/entrada no coinciden: ' + actor.id)
    }
    for (const actor of previous.actors) {
      if (actor.end && !actorIds.has(actor.id)) fail('desaparece un personaje sin salida: ' + actor.id)
    }
  }
}
