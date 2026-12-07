import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { JsonProactivityStore, ProactivityEngine } from '../src/proactivity-engine.ts'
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
