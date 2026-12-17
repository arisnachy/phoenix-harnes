import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { parseIdleJob } from '../src/local-learning-scheduler.ts'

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
