import { describe, expect, it } from 'vitest'
import { advanceInitiativeExperiment, activeInitiativeExperiment, parseInitiativeExperiment, verifiedInitiativeExperimentReview, INITIATIVE_EXPERIMENT_OUTPUT_SCHEMA, INITIATIVE_EXPERIMENT_OUTPUT_GUIDE } from '../src/initiative-experiment.ts'

const proposal = { kind: 'proposal' as const, title: 'Verificar un fallo de inventario',
  next: 'Comparar una observación autorizada con el resultado anterior.' }
const t1 = '2027-01-01T04:00:00.000Z'
const t2 = '2027-01-01T04:15:00.000Z'
const t3 = '2027-01-01T04:30:00.000Z'
const t4 = '2027-01-01T04:45:00.000Z'

function start() {
  const result = advanceInitiativeExperiment(undefined, 0, 'owner-task:deliver:t1', t1, proposal)
  if (result.experiment === undefined) throw Error('missing experiment')
  return result.experiment
}

describe('Finix next experiment', () => {
  it('records one stable bounded task per proposal without treating it as completed work', () => {
    const first = start()
    expect(first).toMatchObject({ state: 'pending', attempts: 0, revision: 0, title: proposal.title, next: proposal.next })
    expect(start().id).toBe(first.id)
    expect(parseInitiativeExperiment(JSON.parse(JSON.stringify(first)), 0)).toEqual(first)
    expect(activeInitiativeExperiment(first, 0)).toEqual(first)
    expect(activeInitiativeExperiment(first, 1)).toBeUndefined()
  })
  it('requires the same active experiment and an admitted receipt before marking an observation', () => {
    const first = start()
    const unknown = advanceInitiativeExperiment(first, 0, 't2', t2, {
      kind: 'review', id: first.id, outcome: 'observed', observation: 'No comprobado.', evidenceTool: 'fake',
    })
    expect(unknown.experiment).toMatchObject({ state: 'pending', attempts: 1 })
    const accepted = advanceInitiativeExperiment(unknown.experiment, 0, 't3', t3, {
      kind: 'review', id: first.id, outcome: 'observed', observation: 'Se comprobó el inventario local.', evidenceTool: 'system_runtime_inspect',
    })
    expect(accepted.experiment).toMatchObject({ state: 'observed', attempts: 2, evidenceTool: 'system_runtime_inspect' })
    expect(accepted.summary).toContain('Experimento observado:')
    expect(accepted.summary).not.toContain('implementado')
    expect(activeInitiativeExperiment(accepted.experiment, 0)).toBeUndefined()
  })
  it('blocks a stalled task after three cycles without evidence instead of endlessly retrying or replacing it', () => {
    const first = start()
    const a = advanceInitiativeExperiment(first, 0, 't2', t2, undefined)
    const b = advanceInitiativeExperiment(a.experiment, 0, 't3', t3, proposal)
    const c = advanceInitiativeExperiment(b.experiment, 0, 't4', t4, {
      kind: 'review', id: 'wrong-id', outcome: 'observed', observation: 'Unverified stale result must not appear.', evidenceTool: 'phoenix_amplifier',
    })
    expect(a.experiment).toMatchObject({ id: first.id, state: 'pending', attempts: 1 })
    expect(b.experiment).toMatchObject({ id: first.id, state: 'pending', attempts: 2 })
    expect(c.experiment).toMatchObject({ id: first.id, state: 'blocked', attempts: 3 })
    expect(c.summary).toContain('Experimento bloqueado:')
    expect(c.summary).not.toContain('Unverified stale result')
    expect(advanceInitiativeExperiment(c.experiment, 0, 't5', t4, undefined).summary).toBeUndefined()
  })
  it('rejects stale reviews after owner steering and never accepts malformed persisted state', () => {
    const first = start()
    const stale = advanceInitiativeExperiment(first, 1, 't2', t2, {
      kind: 'review', id: first.id, outcome: 'observed', observation: 'Resultado anterior.', evidenceTool: 'system_runtime_inspect',
    })
    expect(stale.summary).toBeUndefined()
    expect(activeInitiativeExperiment(stale.experiment, 1)).toBeUndefined()
    expect(() => parseInitiativeExperiment({ ...first, attempts: 99 }, 0)).toThrow()
    expect(() => parseInitiativeExperiment({ ...first, revision: 2 }, 0)).toThrow()
    expect(() => parseInitiativeExperiment({ ...first, state: 'observed', observation: 'Inventado.' }, 0)).toThrow()
  })
})


it('keeps a detailed bounded receipt from the real local model rather than silently losing the successful cycle', () => {
  const first = start()
  const observation = ('Synthetic inventory check confirmed three cases and its limits. '.repeat(14)).slice(0, 746).trim()
  expect(observation.length).toBeGreaterThan(450)
  const raw = { kind: 'review', id: first.id, outcome: 'observed', observation, evidenceTool: 'phoenix_amplifier' }
  const reviewed = verifiedInitiativeExperimentReview(raw, first.id, ['phoenix_amplifier'])
  expect(reviewed).toMatchObject({ kind: 'review', observation, evidenceTool: 'phoenix_amplifier' })
  const transition = advanceInitiativeExperiment(first, 0, 't2', t2, reviewed)
  expect(transition.experiment).toMatchObject({ state: 'observed', attempts: 1 })
  expect(transition.experiment?.observation?.length).toBeLessThanOrEqual(450)
  expect(transition.experiment?.observation).toContain('historial')
  expect(transition.summary).toContain(observation)
  expect(parseInitiativeExperiment(JSON.parse(JSON.stringify(transition.experiment)), 0)).toEqual(transition.experiment)
  expect(() => parseInitiativeExperiment({ ...transition.experiment, observation }, 0)).toThrow()
  expect(verifiedInitiativeExperimentReview(raw, first.id, [])).toBeUndefined()
  expect(verifiedInitiativeExperimentReview({ ...raw, id: 'another-id' }, first.id, ['phoenix_amplifier'])).toBeUndefined()
  expect(verifiedInitiativeExperimentReview({ ...raw, observation: 'x'.repeat(801) }, first.id, ['phoenix_amplifier'])).toBeUndefined()
  expect(verifiedInitiativeExperimentReview({ ...raw, observation: 'Invalid\u0000receipt' }, first.id, ['phoenix_amplifier'])).toBeUndefined()
  expect(INITIATIVE_EXPERIMENT_OUTPUT_SCHEMA.properties?.observation?.description).toContain('800')
  expect(INITIATIVE_EXPERIMENT_OUTPUT_GUIDE).toContain('800')
})
