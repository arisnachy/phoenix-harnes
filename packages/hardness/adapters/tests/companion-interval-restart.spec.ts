import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { JsonProactivityStore, ProactivityDeferredError, ProactivityEngine } from '../src/proactivity-engine.ts'

describe('Finix interrupted local interval delivery', () => {
  it.each(['latest', 'skip'] as const)('retries the leased occurrence after a restart under %s catch-up', async (catchUp) => {
    const directory = await mkdtemp(join(tmpdir(), 'finix-interrupted-run-'))
    const ledger = join(directory, 'active.json')
    const recoveredLedger = join(directory, 'interrupted.json')
    const firstLease = Promise.withResolvers<{ scheduledFor: string; idempotencyKey: string }>()
    const release = Promise.withResolvers<undefined>()
    const engine = new ProactivityEngine(new JsonProactivityStore(ledger), {
      async execute({ scheduledFor, idempotencyKey }) {
        firstLease.resolve({ scheduledFor, idempotencyKey })
        await release.promise
        throw new ProactivityDeferredError('end the original test process')
      },
    })
    let originalPass: Promise<void> | undefined
    try {
      const runAt = '2026-12-02T08:00:00.000Z'
      const task = await engine.create({
        title: 'Revisión local', instruction: 'Revisa y resume el estado local.',
        targetAgentId: 'kira-session', runAt, createdBy: 'user', delivery: 'work',
        executionPolicy: 'companion-local', recurrence: { kind: 'interval', everyMs: 3600_000 }, catchUp,
      })
      originalPass = engine.runDue(new Date(runAt))
      const lease = await firstLease.promise
      expect(lease.scheduledFor).toBe(runAt)
      expect(await engine.get(task.id)).toMatchObject({ status: 'running', history: [] })
      // The new process sees only what was durable at the crash boundary, never
      // the original executor's later cleanup or return.
      await copyFile(ledger, recoveredLedger)
      release.resolve(undefined)
      await originalPass

      const execute = vi.fn(async () => ({ summary: 'Resumen recuperado' }))
      const restarted = new ProactivityEngine(new JsonProactivityStore(recoveredLedger), { execute })
      const recoveredAt = new Date('2026-12-02T11:30:00.000Z')
      await restarted.runDue(recoveredAt)
      expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        scheduledFor: lease.scheduledFor, idempotencyKey: lease.idempotencyKey,
        task: expect.objectContaining({ id: task.id, targetAgentId: 'kira-session' }),
      }))
      expect(await restarted.get(task.id)).toMatchObject({
        status: 'scheduled', nextRunAt: '2026-12-02T12:00:00.000Z',
        history: [{ ...lease, phase: 'deliver', status: 'completed', summary: 'Resumen recuperado' }],
      })
      const reloaded = new ProactivityEngine(new JsonProactivityStore(recoveredLedger), { execute })
      await reloaded.runDue(recoveredAt)
      expect(execute).toHaveBeenCalledTimes(1)
    } finally {
      release.resolve(undefined)
      await originalPass
      await rm(directory, { recursive: true, force: true })
    }
  })
})
