import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { learningWindow, parseIdleJob } from '../src/local-learning-scheduler.ts'

const job = {
  enabled: true, reviewedData: true, id: 'a'.repeat(32),
  model: resolve('local-model'), train: resolve('train.jsonl'), eval: resolve('eval.jsonl'),
  modelLabel: 'local-32B', backend: 'airllm', steps: 20, idleSeconds: 600,
}
describe('Local idle training admission', () => {
  it('accepts only an explicit bounded reviewed job', () => {
    expect(parseIdleJob(job)).toMatchObject({ id: job.id, backend: 'airllm' })
    for (const invalid of [
      { enabled: false }, { reviewedData: false }, { id: '../escape' },
      { idleSeconds: 1 }, { steps: 10000 }, { backend: 'fsdp' },
      { model: 'relative' }, { eval: job.train },
    ]) expect(parseIdleJob({ ...job, ...invalid })).toBeUndefined()
  })
})

it('only resumes QLoRA from a local adapter directory', () => {
  const resumeAdapter = resolve('candidate')
  expect(parseIdleJob({ ...job, backend:'qlora', resumeAdapter })?.resumeAdapter).toBe(resumeAdapter)
  expect(parseIdleJob({ ...job, resumeAdapter })).toBeUndefined()
  expect(parseIdleJob({ ...job, backend:'qlora', resumeAdapter:'relative' })).toBeUndefined()
})

it('uses local start-inclusive end-exclusive windows including midnight', () => {
  const night = { startHour: 23, endHour: 6 }
  expect([22, 23, 0, 5, 6].map(hour => learningWindow(night, hour))).toEqual([false, true, true, true, false])
  expect(learningWindow({}, 12)).toBe(true)
  expect(learningWindow({ startHour: 1, endHour: 3 }, 2)).toBe(true)
  expect(parseIdleJob({ ...job, ...night })).toMatchObject(night)
  for (const bad of [{ startHour: 1 }, { startHour: 24, endHour: 1 }, { startHour: 2, endHour: 2 }]) {
    expect(parseIdleJob({ ...job, ...bad })).toBeUndefined()
  }
})

it('keeps a pair of dataset hashes and rejects incomplete pins', () => {
  const pins = { trainSha256: 'a'.repeat(64), evalSha256: 'b'.repeat(64) }
  expect(parseIdleJob({ ...job, ...pins })).toMatchObject(pins)
  expect(parseIdleJob({ ...job, trainSha256: pins.trainSha256 })).toBeUndefined()
  expect(parseIdleJob({ ...job, ...pins, evalSha256: 'bad' })).toBeUndefined()
})
