import { describe, expect, it } from 'vitest'
import type { ProactivityTask } from '../src/proactivity-engine.ts'
import { buildProactivityAttentionItems } from '../src/proactivity-runtime.ts'

const NOW = new Date('2026-09-29T16:00:00.000Z')

function task(overrides: Partial<ProactivityTask>): ProactivityTask {
  return {
    id: 'task-1',
    title: 'NBA intelligence',
    instruction: 'Analyze the slate.',
    createdBy: 'user',
    createdAt: '2026-09-20T12:00:00.000Z',
    updatedAt: '2026-09-29T15:30:00.000Z',
    nextRunAt: '2026-09-30T16:00:00.000Z',
    recurrence: { kind: 'interval', everyMs: 86_400_000 },
    catchUp: 'latest',
    visibility: 'visible',
    delivery: 'work',
    senderIdentity: 'auto',
    status: 'scheduled',
    history: [],
    ...overrides,
  }
}

describe('proactivity home attention ranking', () => {
  it('surfaces a material recurring background result and suppresses unchanged checks', () => {
    const material = task({
      history: [{
        phase: 'deliver', scheduledFor: '2026-09-29T15:00:00.000Z', idempotencyKey: 'a',
        startedAt: '2026-09-29T15:00:00.000Z', finishedAt: '2026-09-29T15:02:00.000Z',
        status: 'completed', summary: 'Two games now meet the user-defined value threshold.',
      }],
    })
    const unchanged = task({
      id: 'task-2',
      history: [{
        phase: 'deliver', scheduledFor: '2026-09-29T15:00:00.000Z', idempotencyKey: 'b',
        startedAt: '2026-09-29T15:00:00.000Z', finishedAt: '2026-09-29T15:03:00.000Z',
        status: 'completed', summary: 'NO_MATERIAL_UPDATE',
      }],
    })

    expect(buildProactivityAttentionItems([unchanged, material], NOW)).toEqual([
      expect.objectContaining({
        taskId: 'task-1', kind: 'result', title: 'NBA intelligence',
        detail: 'Two games now meet the user-defined value threshold.',
      }),
    ])
  })

  it('keeps recurring work quiet before results unless an upcoming cue is explicit', () => {
    const quiet = task({ id: 'quiet' })
    const classPrep = task({
      id: 'class', title: 'MGC-100', attentionText: 'Conviene preparar la próxima clase.',
      attentionPriority: 'high', nextRunAt: '2026-09-29T20:00:00.000Z',
    })
    const oneShot = task({
      id: 'trial', title: 'Sentry Business', delivery: 'chat', recurrence: { kind: 'once' },
      nextRunAt: '2026-09-30T14:00:00.000Z', attentionPriority: 'normal',
    })

    const items = buildProactivityAttentionItems([quiet, oneShot, classPrep], NOW)
    expect(items.map(item => item.taskId)).toEqual(['class', 'trial'])
    expect(items[0]).toMatchObject({ kind: 'upcoming', detail: 'Conviene preparar la próxima clase.' })
  })

  it('ranks actionable recent failures, suppresses contextless failures, and respects attention off', () => {
    const failure = task({
      id: 'failed', title: 'Inbox review', status: 'failed', delivery: 'chat',
      attentionText: 'La revisión del correo no pudo completarse; revisa la conexión de Gmail.',
      history: [{
        phase: 'deliver', scheduledFor: '2026-09-29T15:00:00.000Z', idempotencyKey: 'f',
        startedAt: '2026-09-29T15:00:00.000Z', finishedAt: '2026-09-29T15:01:00.000Z',
        status: 'failed', error: 'connector unavailable',
      }],
    })
    const contextless = task({
      id: 'test-failure', title: 'Prueba realizada', status: 'failed', delivery: 'chat',
      history: [{
        phase: 'deliver', scheduledFor: '2026-09-29T15:00:00.000Z', idempotencyKey: 'x',
        startedAt: '2026-09-29T15:00:00.000Z', finishedAt: '2026-09-29T15:01:00.000Z',
        status: 'failed', error: 'test failure',
      }],
    })
    const hidden = task({ id: 'hidden', attentionMode: 'off', attentionPriority: 'high' })

    expect(buildProactivityAttentionItems([hidden, contextless, failure], NOW)).toEqual([
      expect.objectContaining({
        taskId: 'failed',
        kind: 'failure',
        detail: 'La revisión del correo no pudo completarse; revisa la conexión de Gmail.',
      }),
    ])
  })
})

it('does not surface an old failure after a successful delivery, but surfaces a new recurrence', () => {
  const history: ProactivityTask['history'] = [
    { phase: 'deliver', scheduledFor: '2026-09-29T14:00:00.000Z', idempotencyKey: 'failed', startedAt: '2026-09-29T14:00:00.000Z', finishedAt: '2026-09-29T14:01:00.000Z', status: 'failed', error: 'offline' },
    { phase: 'deliver', scheduledFor: '2026-09-29T15:00:00.000Z', idempotencyKey: 'success', startedAt: '2026-09-29T15:00:00.000Z', finishedAt: '2026-09-29T15:01:00.000Z', status: 'completed', summary: 'Recovered with new evidence.' },
  ]
  const recovered = task({ attentionText: 'Check connection', history })
  expect(buildProactivityAttentionItems([recovered], NOW).map(row => row.kind)).toEqual(['result'])
  const failedAgain = task({ ...recovered, history: [...history, { ...history[0]!, idempotencyKey: 'again', finishedAt: '2026-09-29T15:30:00.000Z' }] })
  expect(buildProactivityAttentionItems([failedAgain], NOW).map(row => row.kind)).toEqual(['failure'])
})

it('retains lower-ranked candidates until persisted acknowledgments have been applied', () => {
  const tasks = Array.from({ length: 12 }, (_, index) => task({ id: `candidate-${index}`, recurrence: { kind: 'once' } }))
  expect(buildProactivityAttentionItems(tasks, NOW)).toHaveLength(12)
})

it('keeps one notification revision for consecutive identical checks and issues a fresh one on change', () => {
  const check = (hour: string, summary: string) => {
    const at = '2026-09-29T' + hour + ':00:00.000Z'
    return { phase: 'deliver' as const, scheduledFor: at, idempotencyKey: at,
      startedAt: at, finishedAt: at, status: 'completed' as const, summary }
  }
  const first = check('13', 'A new document arrived.')
  const second = check('14', first.summary)
  const third = check('15', 'Two new documents arrived.')
  const item = (...history: typeof first[]) => buildProactivityAttentionItems([task({ history })], NOW)[0]
  expect(item(first, second)).toEqual(item(first))
  expect(item(first, second, third)?.revision).not.toEqual(item(first)?.revision)
})
