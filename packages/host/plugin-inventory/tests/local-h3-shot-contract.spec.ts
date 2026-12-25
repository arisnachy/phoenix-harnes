import { expect, it } from 'vitest'
import { directShots } from '../src/local-h3-shot-contract.js'

const base = { imagePrompt: 'A station at night', videoPrompt: 'Arrival' }
it('keeps a destination, prop owner and background actor across a camera cut', () => {
  const end = 'Nora inside room B, key in left hand, porter exits right'
  const scenes = [
    '[state-in: Nora outside room B] Walks through door B. [state-out: ' + end + ']',
    '[cut] [state-in: ' + end + '] Sets key down. [state-out: key on table]',
  ]
  const plan = directShots({ ...base, scenes })
  expect(plan[1]?.opening).toBe(plan[0]?.closing)
  expect(plan[0]?.direction).not.toContain('Sets key down')
  for (const changed of ['at pool', 'porter enters', 'key in right hand']) {
    expect(() => directShots({ ...base, scenes: [scenes[0] ?? '', (scenes[1] ?? '').replace(end, changed)] })).toThrow(/Tomas 1 y 2/u)
  }
})
it('permits an explicit time jump and rejects a contradictory opening', () => {
  expect(directShots({ ...base, scenes: [
    '[state-in: dawn] Run. [state-out: noon]',
    '[scene change] [transition: years later] [state-in: night] Sit. [state-out: seated]',
  ] })).toHaveLength(2)
  expect(() => directShots({ ...base, scenes: ['[cast: Jules] [anchor: Jules standing hugging knees] Wait.'] })).toThrow(/poses/u)
})
it('keeps two visible performers in frame and preserves the named speaker', () => {
  const shot = directShots({ ...base, scenes: [
    '[cast: Sol, Luz] [anchor: Luz left, Sol right] [speaker: Sol] Close shot on Sol. She turns.',
  ] })[0]
  expect(shot?.action).toContain('[speaker: Sol] Medium wide two-shot')
  expect(shot?.action).toContain('She turns.')
  expect(shot?.direction).not.toContain('[cast:')
})
