import { describe, expect, it, vi } from 'vitest'
import { finixInstruction, loadFinixOutput, parseFinixOutput, resolveFinixMessage, sendFinixMessage, setFinixRecipient } from '../src/client/input/finix-channel.ts'
describe('Finix shared composer', () => {
  it('recognizes exact leading addresses and custom names, not file mentions', () => {
    expect(finixInstruction('@finix revisa esto', 'Finix')).toBe('revisa esto')
    expect(finixInstruction('@FÉNIX hola', 'Finix')).toBe('hola')
    expect(finixInstruction('@phoenix hola', 'Finix')).toBe('hola')
    expect(finixInstruction('@"Mi ave" hola', 'Mi ave')).toBe('hola')
    expect(finixInstruction('@mi-ave hola', 'Mi ave')).toBe('hola')
    expect(finixInstruction('@kira hola', 'Kira')).toBeUndefined()
    expect(finixInstruction('@finix.ts hola', 'Finix')).toBeUndefined()
    expect(finixInstruction('Lee @finix', 'Finix')).toBeUndefined()
  })
  it('isolates actual companion outputs', () => {
    const entry = { id: '1', title: 'Prueba', status: 'completed', recentHistory: [{ status: 'completed', summary: 'Resultado real' }] }
    expect(parseFinixOutput([entry, { ...entry, executionPolicy: 'companion-local' }])).toEqual([entry])
  })
})

it('surfaces a verified resident observation without exposing raw JSON or unrelated tasks', () => {
  const summary = JSON.stringify({ identity: 'finix', tools: 5, capabilities: 10, degraded: 1, failed: 2, repeated: 1, due: 0, running: 0, memory: 'normal', next: 'diagnose' })
  const result = parseFinixOutput([{ id: 'r', title: 'Supervisión', status: 'scheduled', executionPolicy: 'companion-resident', recentHistory: [{ status: 'completed', summary }] }])
  expect(result[0]?.resident).toBe(true)
  expect(result[0]?.recentHistory[0]?.summary).toContain('Investigar tareas fallidas')
  expect(result[0]?.recentHistory[0]?.summary).not.toContain('{"identity"')
})

it('keeps a selected recipient in the same session and allows explicit overrides', () => {
  expect(resolveFinixMessage('hola', 'session-a')).toBeUndefined()
  setFinixRecipient('session-a', true)
  expect(resolveFinixMessage('¿qué puedes hacer?', 'session-a')).toBe('¿qué puedes hacer?')
  expect(resolveFinixMessage('hola', 'session-b')).toBeUndefined()
  expect(resolveFinixMessage('@Kira hola', 'session-a')).toBeUndefined()
  expect(resolveFinixMessage('/model', 'session-a')).toBeUndefined()
  setFinixRecipient('session-a', false)
  expect(resolveFinixMessage('hola', 'session-a')).toBeUndefined()
})
it('does not issue unsolicited notices for routine healthy monitoring', () => {
  const summary = JSON.stringify({ identity: 'finix', tools: 5, capabilities: 10, degraded: 0, failed: 0, repeated: 0, due: 0, running: 0, memory: 'normal', next: 'observe' })
  const rows = parseFinixOutput([{ id: 'r', title: 'Monitor', status: 'scheduled', executionPolicy: 'companion-resident', recentHistory: [{ status: 'completed', summary }] }])
  expect(rows[0]?.initiative).toBeUndefined()
})

it.each(['normal', 'unknown', 'pressure'])('announces memory pressure only with matching evidence (%s)', (memory) => {
  const summary = JSON.stringify({
    identity: 'finix', tools: 3, capabilities: 4, degraded: 0, failed: 0, repeated: 0, due: 0, running: 0,
    memory, next: 'resources',
  })
  const rows = parseFinixOutput([{
    id: 'monitor', title: 'Monitor', status: 'scheduled', executionPolicy: 'companion-resident',
    residentObservationCurrent: true, recentHistory: [{ status: 'completed', summary }],
  }])
  expect(rows[0]?.recentHistory[0]?.summary).toContain('Observación del sistema')
  if (memory === 'pressure') expect(rows[0]?.initiative).toContain('presión de memoria')
  else expect(rows[0]?.initiative).toBeUndefined()
})

it.each([false, undefined])('keeps unverified resident observations in history without a new notice (%s)', (residentObservationCurrent) => {
  const summary = JSON.stringify({ identity: 'finix', tools: 3, capabilities: 4, degraded: 0,
    failed: 0, repeated: 0, due: 0, running: 0, memory: 'pressure', next: 'resources' })
  const rows = parseFinixOutput([{
    id: 'monitor', title: 'Monitor', status: 'scheduled', executionPolicy: 'companion-resident',
    residentObservationCurrent, recentHistory: [{ status: 'completed', summary }],
  }])
  expect(rows[0]?.recentHistory[0]?.summary).toContain('Observación del sistema')
  expect(rows[0]?.initiative).toBeUndefined()
})

it('uses the same resident RPC without switching the selected main recipient', async () => {
  const call = vi.fn(async () => ({ ok: true, value: {
    id: 'accepted-task', executionPolicy: 'companion-local', status: 'scheduled',
  } }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof sendFinixMessage>[0]
  const signal = new AbortController().signal
  setFinixRecipient('direct-dock', false)
  await sendFinixMessage(connection, 'direct-dock', '  misión: revisar  ', signal)
  expect(call).toHaveBeenCalledWith('/phoenix-tasks', 'finix-chat', { sessionId: 'direct-dock', instruction: 'misión: revisar' }, signal)
  const attemptId = 'c'.repeat(32)
  await sendFinixMessage(connection, 'direct-dock', 'revisa', signal, attemptId)
  expect(call).toHaveBeenLastCalledWith('/phoenix-tasks', 'finix-chat', {
    sessionId: 'direct-dock', instruction: 'revisa', attemptId,
  }, signal)
  expect(resolveFinixMessage('Hola Kira', 'direct-dock')).toBeUndefined()
  await expect(sendFinixMessage(connection, 'direct-dock', '  ', signal)).rejects.toThrow()
  await expect(sendFinixMessage(connection, 'direct-dock', 'a'.repeat(6001), signal)).rejects.toThrow()
  await expect(sendFinixMessage(undefined, 'direct-dock', 'Hola', signal)).rejects.toThrow('Host desconectado')
  expect(call).toHaveBeenCalledTimes(2)
})

it('rejects a partial companion row rather than reporting an empty feed', () => {
  expect(() => parseFinixOutput([
    { id: 'a', title: 'Encargo', status: 'running', executionPolicy: 'companion-local' },
  ])).toThrow('Respuesta de Finix inválida')
})

it('does not treat a previous completed run as current when the latest companion record is unreadable', () => {
  expect(() => parseFinixOutput([
    { id: 'a', title: 'Encargo', status: 'running', executionPolicy: 'companion-local', recentHistory: [
      { status: 'completed', summary: 'Resultado anterior' }, null,
    ] },
  ])).toThrow('Respuesta de Finix inválida')
})


it('requests only the active Finix conversation or unbound home feed', async () => {
  const call = vi.fn(async () => ({ ok: true, value: [] }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof loadFinixOutput>[0]
  const signal = new AbortController().signal
  await expect(loadFinixOutput(connection, signal, 'session-a')).resolves.toEqual([])
  expect(call).toHaveBeenLastCalledWith('/phoenix-tasks', 'finix-output', { sessionId: 'session-a' }, signal)
  await expect(loadFinixOutput(connection, signal)).resolves.toEqual([])
  expect(call).toHaveBeenLastCalledWith('/phoenix-tasks', 'finix-output', {}, signal)
})

it('reports a cancelled admission receipt without claiming it was accepted again', async () => {
  const call = vi.fn(async () => ({ ok: true, value: { id: 'existing', executionPolicy: 'companion-local', status: 'cancelled' } }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof sendFinixMessage>[0]
  await expect(sendFinixMessage(connection, 'dock', 'Revisar', new AbortController().signal, 'c'.repeat(32)))
    .resolves.toBe('cancelled')
  expect(call).toHaveBeenCalledOnce()
})

it.each([
  null,
  { status: 'scheduled', executionPolicy: 'companion-local' },
  { id: 'task', status: 'unexpected', executionPolicy: 'companion-local' },
  { id: 'task', status: 'scheduled', executionPolicy: 'companion-resident' },
])('keeps an unconfirmed Finix submission retryable: %j', async (value) => {
  const call = vi.fn(async () => ({ ok: true, value }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof sendFinixMessage>[0]
  const attemptId = 'd'.repeat(32)
  await expect(sendFinixMessage(connection, 'dock', 'Revisar', new AbortController().signal, attemptId))
    .rejects.toThrow('El Host no confirmó la solicitud')
  expect(call).toHaveBeenCalledOnce()
})

it('maintains an unambiguous legacy clear receipt without sharing an occurrence identity', () => {
  const first = '2026-12-06T14:00:00.000Z'
  const second = '2026-12-06T15:00:00.000Z'
  const finishedAt = '2026-12-06T15:01:00.000Z'
  const outcome = (scheduledFor: string) => ({ scheduledFor, finishedAt, phase: 'deliver', status: 'completed' })
  const parse = (...recentHistory: unknown[]) => parseFinixOutput([{
    id: 'legacy', title: 'Misión de prueba', status: 'scheduled', executionPolicy: 'companion-local',
    recurrence: { kind: 'interval' }, recentHistory,
  }])[0]
  const prior = parse(outcome(first))
  const latest = parse(outcome(first), outcome(second))
  expect(prior?.legacyRevision).toBe(finishedAt)
  expect(latest?.legacyRevision).toBeUndefined()
  expect(latest?.revision).not.toBe(prior?.revision)
})

it('uses a canonical scheduled time from the Host, not a stale or malformed value', () => {
  const base = { executionPolicy: 'companion-local', title: 'Mission', recurrence: { kind: 'interval' }, recentHistory: [] }
  const next_run_at = '2026-12-12T16:30:00.000Z'
  const rows = parseFinixOutput([
    { ...base, id: 'scheduled', status: 'scheduled', next_run_at },
    { ...base, id: 'paused', status: 'paused', next_run_at },
    { ...base, id: 'bad', status: 'scheduled', next_run_at: 'tomorrow' },
  ])
  expect(rows.find(row => row.id === 'scheduled')?.nextRunAt).toBe(next_run_at)
  expect(rows.find(row => row.id === 'paused')?.nextRunAt).toBeUndefined()
  expect(rows.find(row => row.id === 'bad')?.nextRunAt).toBeUndefined()
})

it('shows the next scheduled run from the camel-case Finix Host response', async () => {
  const nextRunAt = '2026-12-12T16:30:00.000Z'
  const base = { executionPolicy: 'companion-local', title: 'Mission',
    recurrence: { kind: 'interval', everyMs: 3600_000 }, recentHistory: [] }
  const call = vi.fn(async () => ({ ok: true, value: [
    { ...base, id: 'scheduled', status: 'scheduled', nextRunAt },
    { ...base, id: 'conflicting', status: 'scheduled', nextRunAt, next_run_at: '2026-12-13T16:30:00.000Z' },
    { ...base, id: 'malformed', status: 'scheduled', nextRunAt: 'tomorrow', next_run_at: nextRunAt },
    { ...base, id: 'running', status: 'running', nextRunAt },
    { ...base, id: 'immediate', status: 'scheduled', recurrence: { kind: 'once' }, nextRunAt },
  ] }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof loadFinixOutput>[0]
  const rows = await loadFinixOutput(connection, new AbortController().signal, 'scheduled-mission')
  expect(rows.find(row => row.id === 'scheduled')?.nextRunAt).toBe(nextRunAt)
  expect(rows.find(row => row.id === 'conflicting')?.nextRunAt).toBe(nextRunAt)
  expect(rows.find(row => row.id === 'malformed')?.nextRunAt).toBeUndefined()
  expect(rows.find(row => row.id === 'running')?.nextRunAt).toBeUndefined()
  expect(rows.find(row => row.id === 'immediate')?.nextRunAt).toBeUndefined()
})

it('rejects duplicate companion task identities instead of merging unrelated receipts', () => {
  const row = { id: 'same-task', title: 'Encargo', status: 'scheduled', recentHistory: [], executionPolicy: 'companion-local' }
  expect(() => parseFinixOutput([row, { ...row, status: 'completed' }])).toThrow('Respuesta de Finix inválida')
  expect(parseFinixOutput([row, { ...row, executionPolicy: 'ordinary' }])).toHaveLength(1)
})

it('keeps preparation out of recurring mission results but reports a preparation failure', () => {
  const delivery = {
    phase: 'deliver', status: 'completed', scheduledFor: '2026-12-08T08:00:00.000Z',
    finishedAt: '2026-12-08T08:01:00.000Z', summary: 'Resultado entregado.',
  }
  const prepare = {
    phase: 'prepare', status: 'completed', scheduledFor: '2026-12-08T09:00:00.000Z',
    finishedAt: '2026-12-08T08:30:00.000Z', summary: 'Preparación interna.',
  }
  const parse = (...recentHistory: unknown[]) => parseFinixOutput([{
    id: 'mission', title: 'Misión', status: 'scheduled', executionPolicy: 'companion-local',
    recurrence: { kind: 'interval' }, recentHistory,
  }])[0]
  const previous = parse(delivery)
  expect(parse(delivery, prepare)).toMatchObject({
    revision: previous?.revision, recentHistory: [{ status: 'completed', summary: 'Resultado entregado.' }],
  })
  expect(parse(prepare)?.recentHistory).toEqual([])
  const failure = parse(delivery, { ...prepare, status: 'failed', error: 'No se pudo preparar.' })
  expect(failure?.recentHistory.at(-1)).toEqual({ status: 'failed', error: 'No se pudo preparar.' })
  expect(failure?.revision).not.toBe(previous?.revision)
})
