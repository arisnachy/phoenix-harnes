// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { InputHub } from '../src/client/input/hub.ts'
import type { ClientContext, SessionFace } from '@phoenix-ai/dsh-client-runtime/client'
import { finixInstruction, parseFinixOutput, resolveFinixMessage, sendFinixMessage, setFinixRecipient, createForegroundActivityReporter } from '../src/client/input/finix-channel.ts'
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

it('uses the same resident RPC without switching the selected main recipient', async () => {
  const call = vi.fn(async () => ({ ok: true, value: null }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof sendFinixMessage>[0]
  const signal = new AbortController().signal
  setFinixRecipient('direct-dock', false)
  await sendFinixMessage(connection, 'direct-dock', '  misión: revisar  ', signal)
  expect(call).toHaveBeenCalledWith('/phoenix-tasks', 'finix-chat', { sessionId: 'direct-dock', instruction: 'misión: revisar' }, signal)
  expect(resolveFinixMessage('Hola Kira', 'direct-dock')).toBeUndefined()
  await expect(sendFinixMessage(connection, 'direct-dock', '  ', signal)).rejects.toThrow()
  await expect(sendFinixMessage(connection, 'direct-dock', 'a'.repeat(6001), signal)).rejects.toThrow()
  await expect(sendFinixMessage(undefined, 'direct-dock', 'Hola', signal)).rejects.toThrow('Host desconectado')
  expect(call).toHaveBeenCalledTimes(1)
})

it('keeps a normal Desktop prompt in the main conversation regardless of Finix avatar style', async () => {
  const key = 'phoenix.team.avatar-style.default.v1'
  const old = window.localStorage.getItem(key)
  window.localStorage.setItem(key, 'finix')
  const sendSession = vi.fn(async () => ({ kind: 'success' as const }))
  const root = { get: () => ({ sendSession }), bail: async () => undefined } as unknown as ClientContext
  const hub = new InputHub(root, vi.fn() as never)
  const session = { sessionId: 'director-proof' } as SessionFace
  const signal = new AbortController().signal
  try {
    const prompt = 'Hazme un corto anime de misterio'
    await hub['sink'](session, prompt, [], 'queue', signal)
    expect(sendSession).toHaveBeenLastCalledWith(session, prompt, [], 'queue', signal)
    await hub['sink'](session, '@finix-team dirige el proyecto', [], 'queue', signal)
    expect(sendSession).toHaveBeenLastCalledWith(session, '[Finix Team]\ndirige el proyecto', [], 'queue', signal)
  } finally {
    if (old === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, old)
  }
})

it('sends only short-lived activity mode, throttling repeated typing and never queuing a draft on reconnect', async () => {
  const call = vi.fn(async () => ({ ok: true, value: null }))
  const connection = { rpc: { call } } as unknown as Parameters<typeof sendFinixMessage>[0]
  let clock = 10
  let live = connection
  const report = createForegroundActivityReporter(() => live, () => clock)
  report('typing')
  report('typing')
  expect(call).toHaveBeenCalledTimes(1)
  expect(call).toHaveBeenLastCalledWith('/phoenix-tasks', 'foreground-activity', { mode: 'typing' }, expect.anything())
  clock += 1700
  report('typing')
  report('voice')
  expect(call).toHaveBeenCalledTimes(3)
  expect(call).toHaveBeenLastCalledWith('/phoenix-tasks', 'foreground-activity', { mode: 'voice' }, expect.anything())
  live = undefined
  clock += 2000
  report('typing')
  expect(call).toHaveBeenCalledTimes(3)
  live = connection
  report('typing')
  expect(call).toHaveBeenCalledTimes(4)
})

it('shows a confirmed inventory change naturally and keeps the revision stable across fluctuations', () => {
  const base = { identity: 'finix', tools: 253, capabilities: 406, degraded: 0, failed: 0, repeated: 0, due: 0, running: 0, memory: 'normal' }
  const item = (next: string, inventory: Record<string, unknown>, tools = 253, finishedAt = '2027-01-01T05:25:18.122Z') => ({
    id: 'resident', title: 'Finix residente', status: 'scheduled', executionPolicy: 'companion-resident',
    recentHistory: [{ status: 'completed', finishedAt, summary: JSON.stringify({ ...base, tools, next, inventory, hidden: 'DO_NOT_SHOW' }) }],
  })
  const since = '2027-01-01T05:24:43.133Z'
  const baseline = { baselineTools: 802, baselineCapabilities: 955, since }
  const partial = parseFinixOutput([item('observe', { ...baseline, state: 'partial', consecutive: 1 })])[0]!
  expect(partial.recentHistory[0]?.summary).toContain('pendiente de confirmación')
  expect(partial.initiative).toBeUndefined()
  const reduced = { ...baseline, state: 'reduced', consecutive: 2, review: true }
  const first = parseFinixOutput([item('verify', reduced)])[0]!
  const second = parseFinixOutput([item('verify', reduced, 257, '2027-01-01T05:54:48.375Z')])[0]!
  expect(first.initiative).toContain('802')
  expect(first.initiative).toContain('253')
  expect(first.initiative).toContain('955')
  expect(first.initiative).toContain('406')
  expect(first.revision).toBe(second.revision)
  expect(JSON.stringify(first)).not.toContain('DO_NOT_SHOW')
  expect(parseFinixOutput([item('verify', { ...reduced, since: 'not-a-date' })])[0]?.initiative).toBeUndefined()
})

it('shows pending review count in resident output without repeating a quiet unsolicited initiative', () => {
  const base = { identity: 'finix', tools: 802, capabilities: 955, degraded: 0, failed: 0, repeated: 0,
    due: 0, running: 0, memory: 'normal', next: 'observe' }
  const candidate = (revision: string) => ({ candidate: { capability: 'fixture-' + revision.slice(0, 1), revision,
    reason: 'missing-dependency', missingDependencies: 1, unresolvedCases: 0, state: 'review-required', mayApply: false },
  at: '2027-01-01T04:00:00.000Z' })
  const rows = (pendingReviews: unknown) => parseFinixOutput([{ id: 'r', title: 'Monitor', status: 'scheduled',
    executionPolicy: 'companion-resident', recentHistory: [{ status: 'completed', summary: JSON.stringify({ ...base, pendingReviews }) }] }])
  const valid = rows([candidate('a'.repeat(64)), candidate('b'.repeat(64))])[0]
  expect(valid?.recentHistory[0]?.summary).toContain('Revisiones pendientes: 2')
  expect(valid?.initiative).toBeUndefined()
  expect(JSON.stringify(valid)).not.toContain('fixture-a')
  expect(rows([candidate('a'.repeat(64)), candidate('a'.repeat(64))])[0]?.recentHistory[0]?.summary).not.toContain('Revisiones pendientes')
  const invalid = { ...candidate('b'.repeat(64)), candidate: { ...candidate('b'.repeat(64)).candidate, mayApply: true } }
  expect(rows([invalid])[0]?.recentHistory[0]?.summary).not.toContain('Revisiones pendientes')
})
