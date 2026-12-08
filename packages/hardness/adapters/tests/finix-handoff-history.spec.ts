import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { JsonProactivityStore, MemoryProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
import { createFinixDelegateTool } from '../src/proactivity-tools.ts'

it.each(['failed', 'quiet'] as const)('keeps the previous useful Kira result after a %s occurrence', async (outcome) => {
  const root = await mkdtemp(join(tmpdir(), 'finix-last-useful-'))
  try {
    const signal = new AbortController().signal
    const origin = 'kira-recurring-fixture'
    const origins = new Set([origin])
    const execute = vi.fn(async () => ({ summary: 'Resultado anterior verificado' }))
    const open = () => new ProactivityEngine(new JsonProactivityStore(join(root, 'tasks.json')), { execute })
    const engine = open()
    const handoff = await createFinixDelegateTool(engine).execute(
      { title: 'Consulta periódica', instruction: 'Datos sintéticos', everyHours: 1 },
      { agent: { id: origin }, signal } as never,
    ) as { id: string }
    await engine.runDue(new Date())
    const [previous] = await open().finixHandoffStatuses(origins, signal)
    if (previous?.resultAt === undefined) throw new Error('Missing verified Finix result')
    if (outcome === 'failed') execute.mockRejectedValueOnce(new Error('Private diagnostic fixture'))
    else execute.mockResolvedValueOnce({ summary: 'NO_MATERIAL_UPDATE' })
    await open().runDue(new Date(previous.nextRunAt))
    const reader = open()
    const rows = await reader.finixHandoffStatuses(origins, signal)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: handoff.id, status: outcome === 'failed' ? 'failed' : 'scheduled', resultAt: previous.resultAt,
    })
    await expect(reader.finixHandoffResult(origins, handoff.id, previous.resultAt, signal)).resolves.toEqual({
      originSessionId: origin, id: handoff.id, finishedAt: previous.resultAt, text: 'Resultado anterior verificado', truncated: false,
    })
    expect(JSON.stringify(rows)).not.toMatch(/Private diagnostic fixture|NO_MATERIAL_UPDATE/)
    expect(execute).toHaveBeenCalledTimes(2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps an older scheduled Kira handoff visible when newer completed ones fill the status list', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finix-active-receipts-'))
  try {
    const signal = new AbortController().signal
    const origin = 'kira-receipt-fixture'
    const execute = vi.fn(async () => ({ summary: 'Resultado sintético' }))
    const open = () => new ProactivityEngine(new JsonProactivityStore(join(root, 'tasks.json')), { execute })
    const engine = open()
    const delegate = createFinixDelegateTool(engine)
    const context = { agent: { id: origin }, signal } as never
    const older = await delegate.execute(
      { title: 'Encargo periódico antiguo', instruction: 'Datos sintéticos', everyHours: 1 }, context,
    ) as { id: string }
    await engine.runDue(new Date())
    for (let ii = 0; ii < 12; ii++) {
      await delegate.execute({ title: `Encargo sintético ${ii}`, instruction: 'Datos sintéticos' }, context)
    }
    await engine.runDue(new Date())
    const rows = await open().finixHandoffStatuses(new Set([origin]), signal)
    expect(rows).toHaveLength(12)
    expect(rows[0]).toMatchObject({ id: older.id, status: 'scheduled' })
    expect(rows.slice(1).map(row => row.title)).toEqual(Array.from({ length: 11 }, (_, ii) => `Encargo sintético ${11 - ii}`))
    expect(rows.slice(1).every(row => row.status === 'completed')).toBe(true)
    expect(execute).toHaveBeenCalledTimes(13)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('does not turn a failed delivery write into a failed model execution', async () => {
  const ledger = new MemoryProactivityStore()
  const fault = new Error('synthetic durable write failure')
  const save = vi.fn(async (snapshot: Awaited<ReturnType<typeof ledger.load>>) => {
    if (snapshot.tasks.some(task => task.history.some(row => row.status === 'completed'))) throw fault
    await ledger.save(snapshot)
  })
  const execute = vi.fn(async () => ({ summary: 'Result that did not reach durable storage' }))
  const engine = new ProactivityEngine({ load: () => ledger.load(), save }, { execute })
  const task = await createFinixDelegateTool(engine).execute(
    { title: 'Synthetic durable write', instruction: 'Review fixture' },
    { agent: { id: 'kira-storage-fixture' }, signal: new AbortController().signal } as never,
  ) as { id: string }
  await expect(engine.runDue(new Date())).rejects.toBe(fault)
  expect(execute).toHaveBeenCalledOnce()
  const persisted = await engine.get(task.id)
  expect(persisted?.history).toEqual([])
  expect(persisted?.status).toBe('running')
})

it('keeps paused Kira work visible behind runnable work and ahead of finished receipts', async () => {
  const signal = new AbortController().signal
  const origin = 'kira-paused-work-fixture'
  const execute = vi.fn(async () => ({ summary: 'Resultado sintético' }))
  const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute })
  const delegate = createFinixDelegateTool(engine)
  const context = { agent: { id: origin }, signal } as never
  const paused = await delegate.execute(
    { title: 'Encargo periódico en pausa', instruction: 'Datos sintéticos', everyHours: 1 }, context,
  ) as { id: string }
  await engine.pause(paused.id)
  for (let index = 0; index < 12; index++) {
    await delegate.execute({ title: 'Recibo sintético ' + String(index), instruction: 'Datos sintéticos' }, context)
  }
  await engine.runDue(new Date())
  const pending = await delegate.execute({ title: 'Trabajo pendiente', instruction: 'Datos sintéticos' }, context) as { id: string }
  const rows = await engine.finixHandoffStatuses(new Set([origin]), signal)
  expect(rows).toHaveLength(12)
  expect(rows.slice(0, 2)).toMatchObject([
    { id: pending.id, status: 'scheduled' }, { id: paused.id, status: 'paused' },
  ])
  expect(rows.slice(2).every(row => row.status === 'completed')).toBe(true)
  expect(execute).toHaveBeenCalledTimes(12)
  await expect(engine.finixHandoffStatuses(new Set(['another-origin']), signal)).resolves.toEqual([])
})
