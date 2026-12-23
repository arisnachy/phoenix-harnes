import { expect, it } from 'vitest'
import { checkShotContinuity, type ShotContinuity } from '../src/shot-continuity.ts'

const cast = [{ id: 'elena', voice: 'Voz Elena' }, { id: 'follower', voice: 'Voz del perseguidor' }]
const camera = { position: [0, 2] as const, facing: 'south' as const, framing: 'Plano medio' }
const stance = { position: [1, 1] as const, facing: 'east' as const, pose: 'De pie' }
const clock = { id: 'clock', start: [0, 0] as const, end: [0, 0] as const }
const first: ShotContinuity = {
  beat: 'buscar la llave', phase: 'action', visible: ['elena'], action: 'Elena recoge la llave', location: 'hall', orientation: 'north', camera, join: 'cut',
  actors: [{ id: 'elena', start: stance, end: stance, motion: 'still' },
    { id: 'follower', start: stance, exits: 'door-red', motion: 'east' }],
  props: [clock],
}
const second: ShotContinuity = {
  ...first, beat: 'giro de la cerradura', action: 'Elena gira la llave en la puerta', join: 'continuous',
  actors: [{ id: 'elena', start: stance, end: stance, motion: 'still' },
    { id: 'follower', enters: 'door-red', end: stance, motion: 'west' }],
  dialogue: { speaker: 'elena', voice: 'Voz Elena', literal: 'La puerta está cerrada.' },
}

it('keeps orientation, actor staging, props and voice on a continuous cut', () => {
  expect(() => checkShotContinuity([first, second], cast)).not.toThrow()
})
it('rejects the wrong door, an unintroduced pursuer, a moving clock and reversed motion', () => {
  const [elena, follower] = second.actors
  if (!elena || !follower) throw Error('bad fixture')
  const check = (shot: ShotContinuity) => () => checkShotContinuity([first, shot], cast)
  expect(check({ ...second, actors: [elena, { ...follower, enters: 'door-blue' }] })).toThrow(/puertas/)
  expect(check({ ...second, actors: [elena, { ...follower, id: 'stranger' }] })).toThrow(/identidad/)
  expect(check({ ...second, props: [{ ...clock, end: [1, 0] }] })).toThrow(/estático/)
  expect(check({ ...second, actors: [{ ...elena, end: { ...stance, position: [2, 1] }, motion: 'west' }, follower] })).toThrow(/dirección/)
  expect(check({ ...second, beat: first.beat, action: first.action })).toThrow(/repetida/)
  expect(check({ ...second, dialogue: { literal: 'Hola.', speaker: 'elena', voice: 'Otra voz' } })).toThrow(/voz/)
})


it('allows multiple evolving angles within a beat and preserves a hidden actor across a camera cut', () => {
  const [elena] = second.actors
  if (!elena) throw Error('bad fixture')
  const a: ShotContinuity = { ...first, phase: 'setup', actors: [elena], visible: ['elena'] }
  const b: ShotContinuity = { ...second, beat: a.beat, phase: 'action', join: 'cut', actors: [elena], visible: [],
    dialogue: { speaker: 'elena', offscreen: true, literal: 'La puerta está cerrada.', voice: 'Voz Elena' } }
  expect(() => checkShotContinuity([a, b], cast)).not.toThrow()
  expect(() => checkShotContinuity([a, { ...b, actors: [] }], cast)).toThrow(/hablante/)
  expect(() => checkShotContinuity([a, { ...b, location: 'street' }], cast)).toThrow(/cambio de escena/)
})
