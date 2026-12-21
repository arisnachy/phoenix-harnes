import { cognitionGuidance } from '../src/cognitive-review.ts'
import { classifyMetaFailure } from '../src/metacognition.ts'
import { describe, expect, it } from 'vitest'
import type { CognitiveMemoryRecord } from '@phoenix-ai/dsh-session-learning'
import {
  ExperienceLearningEngine,
  decodeExperienceAggregate,
  experienceMemoryInput,
  fingerprintKey,
  type ExperienceAggregate,
  type ExperienceMaturity,
} from '../src/experience.ts'
import { fingerprintTask } from '../src/task-context.ts'

function completeRuns(count: number, projectId?: string): ExperienceAggregate {
  const engine = new ExperienceLearningEngine()
  let state: ExperienceAggregate | undefined
  for (let run = 0; run < count; run += 1) {
    const startedAt = 1_000 + (run * 10_000)
    engine.beginTask({
      sessionId: 'session-1',
      text: 'Fill the monthly quality survey for Clinic A',
      occurredAt: startedAt,
      ...projectId === undefined ? {} : { projectId },
    })
    engine.observeToolCall('session-1')
    engine.observeUsage('session-1', { inputTokens: 100, outputTokens: 20, reasoningTokens: 10 })
    state = engine.completeVerified('session-1', startedAt + 2_000)
  }
  if (state === undefined) throw new Error('expected completed state')
  return state
}

function recordFor(state: ExperienceAggregate, status: CognitiveMemoryRecord['status'] = 'active'): CognitiveMemoryRecord {
  return {
    id: 'cognitive-test' as never,
    sessionId: 's',
    eventSeq: 1,
    kind: 'lesson',
    layers: ['semantic'],
    content: state.taskSummary,
    summary: state.taskSummary,
    subject: `phoenix.learning.experience.${state.key}`,
    value: JSON.stringify(state),
    entities: [],
    relations: [],
    provenance: {
      sessionId: 's',
      eventSeq: 1,
      sourceEventType: 'test',
      sourceUri: 'session:s#event:1',
      occurredAt: state.lastObservedAt,
    },
    confidence: 1,
    importance: 1,
    frequency: 1,
    validFrom: state.firstObservedAt,
    recordedAt: state.lastObservedAt,
    lastObservedAt: state.lastObservedAt,
    status,
    ...state.projectId === undefined ? {} : { projectId: state.projectId },
  }
}

function aggregateWith(maturity: ExperienceMaturity, overrides: Partial<ExperienceAggregate> = {}): ExperienceAggregate {
  const fingerprint = fingerprintTask('repeatable task')
  return {
    version: 1,
    key: fingerprintKey(fingerprint),
    taskFingerprint: fingerprint,
    taskSummary: 'repeatable task',
    maturity,
    runs: 1,
    verifiedSuccesses: 1,
    failures: 0,
    totalWallTimeMs: 100,
    totalTokens: 10,
    totalToolCalls: 1,
    totalFailedToolCalls: 0,
    totalRetries: 0,
    totalUserInterventions: 0,
    firstObservedAt: 1,
    lastObservedAt: 101,
    recentRuns: [{
      occurredAt: 101,
      wallTimeMs: 100,
      totalTokens: 10,
      toolCalls: 1,
      failedToolCalls: 0,
      retries: 0,
      userInterventions: 0,
      verified: true,
      qualityPassed: true,
    }],
    ...overrides,
  }
}

describe('ExperienceLearningEngine', () => {
  it('records failed and incomplete ordinary work without ever promoting it as verified', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({ sessionId: 'ordinary', text: 'Complete the practice automation form', occurredAt: 100 })
    engine.observeToolCall('ordinary')
    engine.observeToolResult('ordinary', true, 'mcp__chrome__interact')
    engine.observeToolCall('ordinary')
    const first = engine.finishUnverified('ordinary', 190, true)
    expect(first).toMatchObject({
      runs: 1, failures: 1, verifiedSuccesses: 0,
      recentRuns: [{ verified: false, qualityPassed: false, failedTools: ['mcp__chrome__interact'] }],
    })
    expect(engine.completeVerified('ordinary', 200)).toBeUndefined()
    const stored = experienceMemoryInput(first!, { sessionId: 'ordinary', eventSeq: 7, occurredAt: 190 })
    expect(stored.sourceEventType).toBe('experience/unverified-attempt')
    expect(stored.confidence).toBeLessThan(0.8)
    expect(decodeExperienceAggregate(recordFor(first!))).toBeDefined()
    engine.beginTask({ sessionId: 'second', text: 'Complete the practice automation form', occurredAt: 210 })
    engine.observeToolCall('second')
    const followup = engine.completeVerified('second', 300)
    expect(followup?.verifiedSuccesses).toBe(1)
    expect(followup?.failures).toBe(1)
    expect(followup?.recentRuns[0]?.verified).toBe(false)
    expect(followup?.recentRuns[1]?.verified).toBe(true)
  })

  it('does not store greetings or tooling-free chat as unverified task failures', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({ sessionId: 'chat', text: 'Hello Phoenix', occurredAt: 1 })
    expect(engine.finishUnverified('chat', 2)).toBeUndefined()
    expect(engine.matchTask('Hello Phoenix')).toBeUndefined()
  })

  it('turns repeated verified work into durable habit evidence while counting end-to-end time', () => {
    const state = completeRuns(5, 'clinic')
    expect(state).toMatchObject({
      maturity: 'habitual',
      runs: 5,
      verifiedSuccesses: 5,
      totalWallTimeMs: 10_000,
      totalTokens: 650,
      totalToolCalls: 5,
      projectId: 'clinic',
    })
  })

  it('uses novel, repeated, validated and habitual maturity as evidence accumulates', () => {
    expect(completeRuns(1).maturity).toBe('novel')
    expect(completeRuns(2).maturity).toBe('repeated')
    expect(completeRuns(3).maturity).toBe('validated')
    expect(completeRuns(5).maturity).toBe('habitual')
  })

  it('matches prior repeated-task experience by task similarity and project scope', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({
      sessionId: 's1',
      text: 'Fill monthly clinic survey',
      occurredAt: 10,
      projectId: 'clinic-a',
    })
    const learned = engine.completeVerified('s1', 20)
    expect(learned).toBeDefined()

    const matched = engine.matchTask('Complete the monthly survey for the clinic', 'clinic-a')
    expect(matched?.key).toBe(learned?.key)
    expect(engine.matchTask('Complete the monthly survey for the clinic', 'clinic-b')).toBeUndefined()
    expect(engine.matchTask('a y de la', 'clinic-a')).toBeUndefined()

    if (matched !== undefined) {
      ;(matched as { runs: number }).runs = 99
    }
    expect(engine.matchTask('Complete the monthly survey for the clinic', 'clinic-a')?.runs).toBe(1)
  })

  it('aggregates paraphrased repeated tasks while keeping projects isolated', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({
      sessionId: 's1',
      text: 'Fill monthly clinic survey',
      occurredAt: 10,
      projectId: 'clinic-a',
    })
    const first = engine.completeVerified('s1', 20)
    engine.beginTask({
      sessionId: 's2',
      text: 'Complete the monthly survey for the clinic',
      occurredAt: 30,
      projectId: 'clinic-a',
    })
    const second = engine.completeVerified('s2', 40)
    expect(second?.key).toBe(first?.key)
    expect(second?.runs).toBe(2)
    expect(second?.taskSummary).toBe(first?.taskSummary)

    engine.beginTask({
      sessionId: 's3',
      text: 'Complete the monthly survey for the clinic',
      occurredAt: 50,
      projectId: 'clinic-b',
    })
    const isolated = engine.completeVerified('s3', 60)
    expect(isolated?.runs).toBe(1)
    expect(isolated?.projectId).toBe('clinic-b')
  })

  it('skips weak same-project history after a stronger task match is known', () => {
    const strong = aggregateWith('repeated', {
      taskFingerprint: fingerprintTask('Fill monthly clinic quality survey'),
      taskSummary: 'Fill monthly clinic quality survey',
      projectId: 'clinic',
      lastObservedAt: 30,
    })
    const weak = aggregateWith('novel', {
      key: fingerprintKey(fingerprintTask('Compile TypeScript package')),
      taskFingerprint: fingerprintTask('Compile TypeScript package'),
      taskSummary: 'Compile TypeScript package',
      projectId: 'clinic',
      lastObservedAt: 20,
    })
    const engine = new ExperienceLearningEngine()
    engine.restore([recordFor(strong), recordFor(weak)])
    engine.beginTask({
      sessionId: 's',
      text: 'Fill the monthly clinic quality survey',
      occurredAt: 100,
      projectId: 'clinic',
    })
    const state = engine.completeVerified('s', 150)
    expect(state?.key).toBe(strong.key)
    expect(state?.runs).toBe(2)
  })

  it('can retain candidate maturity when repetition exists without enough verified success', () => {
    const seed = aggregateWith('repeated', {
      runs: 2,
      verifiedSuccesses: 1,
      failures: 1,
      lastObservedAt: 50,
    })
    const engine = new ExperienceLearningEngine()
    engine.restore([recordFor(seed)])
    engine.beginTask({ sessionId: 's', text: 'repeatable task', occurredAt: 100 })
    expect(engine.completeVerified('s', 150)?.maturity).toBe('candidate')
  })

  it('counts related user follow-ups as intervention instead of resetting the episode', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({ sessionId: 's', text: 'Fill monthly clinic survey', occurredAt: 100 })
    engine.beginTask({ sessionId: 's', text: 'Fill the clinic survey monthly please', occurredAt: 120 })
    engine.observeToolCall('s')
    engine.observeToolResult('s', true)
    engine.observeToolResult('s', false)
    engine.observeRetry('s')
    const state = engine.completeVerified('s', 200)
    expect(state).toMatchObject({
      totalUserInterventions: 1,
      totalFailedToolCalls: 1,
      totalRetries: 1,
      totalToolCalls: 1,
      totalWallTimeMs: 100,
    })
  })

  it('replaces an unrelated unfinished episode and never promotes it', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({ sessionId: 's', text: 'Fill monthly clinic survey', occurredAt: 100 })
    engine.beginTask({ sessionId: 's', text: 'Compile TypeScript package', occurredAt: 200 })
    const state = engine.completeVerified('s', 260)
    expect(state?.taskSummary).toContain('Compile TypeScript')
    expect(state?.totalWallTimeMs).toBe(60)
  })

  it('ignores counters without an active episode and handles malformed token usage conservatively', () => {
    const engine = new ExperienceLearningEngine()
    engine.observeToolCall('missing')
    engine.observeToolResult('missing', true)
    engine.observeRetry('missing')
    engine.observeUserIntervention('missing')
    engine.observeUsage('missing', { inputTokens: 1, outputTokens: 1 })
    expect(engine.completeVerified('missing', 1)).toBeUndefined()

    engine.beginTask({ sessionId: 's', text: 'Measure resource accounting', occurredAt: 10 })
    engine.observeUsage('s', {
      inputTokens: -1,
      outputTokens: Number.NaN,
      cacheReadTokens: 2.9,
      cacheWriteTokens: Number.POSITIVE_INFINITY,
    })
    engine.observeUserIntervention('s')
    const state = engine.completeVerified('s', 20)
    expect(state?.totalTokens).toBe(2)
    expect(state?.totalUserInterventions).toBe(1)
  })

  it('ignores a task with no fingerprint tokens and supports explicit clear', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({ sessionId: 's', text: 'a y de la', occurredAt: 1 })
    expect(engine.completeVerified('s', 2)).toBeUndefined()
    engine.beginTask({ sessionId: 's', text: 'Useful repeatable task', occurredAt: 3 })
    engine.clear('s')
    expect(engine.completeVerified('s', 4)).toBeUndefined()
  })

  it('restores only active newest durable experience and exposes defensive snapshots', () => {
    const old = aggregateWith('novel', { lastObservedAt: 20 })
    const newer = aggregateWith('repeated', { runs: 2, verifiedSuccesses: 2, lastObservedAt: 40 })
    const engine = new ExperienceLearningEngine()
    engine.restore([
      recordFor(newer, 'forgotten'),
      recordFor(old),
      recordFor(newer),
      recordFor(old),
      { ...recordFor(old), value: '{bad-json', status: 'active' },
    ])
    const snapshot = engine.snapshot(newer.key)
    expect(snapshot?.runs).toBe(2)
    expect(engine.snapshot('missing')).toBeUndefined()
    if (snapshot !== undefined) {
      ;(snapshot as { runs: number }).runs = 99
    }
    expect(engine.snapshot(newer.key)?.runs).toBe(2)
  })

  it('serializes every maturity with bounded confidence and importance', () => {
    const importance = new Map<ExperienceMaturity, number>()
    for (const maturity of ['novel', 'repeated', 'candidate', 'validated', 'habitual'] as const) {
      const state = aggregateWith(maturity)
      const input = experienceMemoryInput(state, { sessionId: 's', eventSeq: 3, occurredAt: 110 })
      importance.set(maturity, input.importance)
      expect(input.subject).toBe(`phoenix.learning.experience.${state.key}`)
      expect(input.confidence).toBeGreaterThan(0.6)
      expect(decodeExperienceAggregate(recordFor(state))?.maturity).toBe(maturity)
    }
    expect(importance.get('habitual')).toBe(0.96)
    expect(importance.get('validated')).toBe(0.9)
    expect(importance.get('novel')).toBe(0.76)

    const projectState = aggregateWith('novel', { projectId: 'clinic' })
    const projectInput = experienceMemoryInput(projectState, { sessionId: 's', eventSeq: 4, occurredAt: 120 })
    expect(projectInput.projectId).toBe('clinic')
    expect(decodeExperienceAggregate(recordFor(projectState))?.projectId).toBe('clinic')
  })

  it('supports zero-run diagnostic serialization without division artifacts', () => {
    const state = aggregateWith('novel', {
      runs: 0,
      verifiedSuccesses: 0,
      totalWallTimeMs: 0,
      totalTokens: 0,
      recentRuns: [],
    })
    const input = experienceMemoryInput(state, { sessionId: 's', eventSeq: 0, occurredAt: 0 })
    expect(input.summary).toContain('avgWallMs=0')
    expect(input.summary).toContain('avgTokens=0')
  })

  it('redacts common secret forms from persisted task summaries', () => {
    const engine = new ExperienceLearningEngine()
    engine.beginTask({
      sessionId: 's',
      text: 'Use api_key=SECRET123 and Bearer abcdef and sk-abcdefgh12345678 to fill report',
      occurredAt: 1,
    })
    const state = engine.completeVerified('s', 2)
    expect(state?.taskSummary).not.toContain('SECRET123')
    expect(state?.taskSummary).not.toContain('sk-abcdefgh12345678')
    expect(state?.taskSummary).toContain('[REDACTED]')
  })

  it('rejects malformed durable aggregate shapes', () => {
    const valid = recordFor(aggregateWith('novel'))
    const { subject: _subject, ...withoutSubject } = valid
    const { value: _value, ...withoutValue } = valid
    const malformed: Array<Partial<CognitiveMemoryRecord>> = [
      withoutSubject,
      { ...valid, subject: 'other.subject' },
      withoutValue,
      { ...valid, value: '{}' },
      { ...valid, value: '[]' },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), key: 1 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), taskSummary: 1 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), taskFingerprint: null }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), taskFingerprint: {} }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), taskFingerprint: { normalized: 'x', tokens: Array.from({ length: 65 }, () => 'x') } }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), taskFingerprint: { normalized: 'x', tokens: [1] } }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), taskFingerprint: { normalized: 'x', tokens: ['x'.repeat(161)] } }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), maturity: 'bad' }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), runs: 'bad' }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), runs: 1.5 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), runs: -1 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), totalWallTimeMs: -1 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), totalFailedToolCalls: -1 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), firstObservedAt: -1 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), projectId: 3 }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), recentRuns: 'bad' }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), recentRuns: Array.from({ length: 13 }, () => aggregateWith('novel').recentRuns[0]) }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), recentRuns: [{}] }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), recentRuns: [null] }) },
    ]
    const validRun = aggregateWith('novel').recentRuns[0]!
    for (const field of ['occurredAt', 'wallTimeMs', 'totalTokens', 'toolCalls', 'failedToolCalls', 'retries', 'userInterventions'] as const) {
      malformed.push({
        ...valid,
        value: JSON.stringify({ ...aggregateWith('novel'), recentRuns: [{ ...validRun, [field]: -1 }] }),
      })
    }
    malformed.push(
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), recentRuns: [{ ...validRun, verified: false }] }) },
      { ...valid, value: JSON.stringify({ ...aggregateWith('novel'), recentRuns: [{ ...validRun, qualityPassed: false }] }) },
    )
    for (const row of malformed) expect(decodeExperienceAggregate(row as CognitiveMemoryRecord)).toBeUndefined()
  })

  it('hashes both token and normalized-only fingerprints deterministically', () => {
    const fingerprint = fingerprintTask('Fill survey 123 for Clinic A')
    expect(fingerprintKey(fingerprint)).toMatch(/^[0-9a-f]{8}$/u)
    expect(fingerprintKey({ normalized: 'fallback', tokens: [] })).toMatch(/^[0-9a-f]{8}$/u)
  })
})

describe('META habit promotion coverage', () => {
  it('does not promote a task after three verified and many unverified runs', () => {
    const engine = new ExperienceLearningEngine()
    for (let i = 0; i < 7; i++) {
      engine.beginTask({ sessionId: 's', text: 'Compile monthly clinic report', occurredAt: i * 100 + 1 })
      engine.observeToolCall('s')
      engine.finishUnverified('s', i * 100 + 20)
    }
    for (let i = 7; i < 10; i++) {
      engine.beginTask({ sessionId: 's', text: 'Compile monthly clinic report', occurredAt: i * 100 + 1 })
      engine.completeVerified('s', i * 100 + 20)
    }
    expect(engine.matchTask('Compile monthly clinic report')).toMatchObject({ runs: 10, verifiedSuccesses: 3, failures: 0, maturity: 'candidate' })
  })
})

it('remembers a structured failure without copying page text and retires the hint after a clean run', () => {
  const engine = new ExperienceLearningEngine()
  const text = 'Review the monthly survey for Clinic A'
  engine.beginTask({ sessionId: 'a', text, occurredAt: 1 })
  engine.observeToolCall('a')
  const failure = classifyMetaFailure({ code: 'TARGET_NOT_FOUND', message: 'untrusted content' })
  engine.observeToolResult('a', true, 'complete_form', failure)
  const state = engine.completeVerified('a', 100)!
  const restored = decodeExperienceAggregate(recordFor(state))!
  expect(cognitionGuidance(restored)).toContain('Never submit twice')
  expect(JSON.stringify(restored)).not.toContain('untrusted content')
  const record = recordFor(state)
  const value = record.value!.replace('"target"', '"arbitrary instruction"')
  expect(decodeExperienceAggregate({ ...record, value })).toBeUndefined()
  engine.beginTask({ sessionId: 'b', text, occurredAt: 200 })
  const clean = engine.completeVerified('b', 300)!
  expect(cognitionGuidance(clean)).not.toContain('Never submit twice')
})

it('links recurring single-tool signals only within one project without leaking other tasks', () => {
  const engine = new ExperienceLearningEngine()
  const run = (text: string, projectId: string, tool: string) => {
    engine.beginTask({ sessionId: text, text, projectId, occurredAt: 10 })
    engine.observeToolCall(text)
    engine.observeToolResult(text, true, tool, 'target')
    return engine.completeVerified(text, 100)!
  }
  const current = run('Inspect the hotel booking calendar', 'a', 'browser')
  run('Update customer addresses', 'b', 'browser')
  run('Calculate payroll totals', 'a', 'desktop')
  expect(engine.relatedSignal(current)).toBeUndefined()
  run('Read confidential scientific publications', 'a', 'browser')
  expect(engine.relatedSignal(current)).toEqual({ otherTasks: 1, verifiedAfterIssue: 1 })
  expect(engine.relatedSignal(completeRuns(1))).toBeUndefined()
})

it('remembers seven equivalent failures across a restart without conflating mixed causes', () => {
  const engine = new ExperienceLearningEngine()
  const run = (text: string, mixed: boolean) => {
    engine.beginTask({ sessionId: text, text, projectId: 'film', occurredAt: 1 })
    for (let i = 0; i < 7; i++) {
      engine.observeToolCall(text)
      engine.observeToolResult(text, true, 'local_video_generation', mixed && i === 2 ? 'permission' : 'transport')
    }
    return engine.finishUnverified(text, 100, true)!
  }
  const first = run('Render the opening scene', false)
  const second = run('Animate a new landscape', false)
  const third = run('Prepare a studio interview', true)
  const restored = new ExperienceLearningEngine()
  restored.restore([recordFor(first), recordFor(second), recordFor(third)])
  expect(cognitionGuidance(decodeExperienceAggregate(recordFor(first)))).toContain('7 times')
  expect(restored.relatedSignal(second)).toEqual({ otherTasks: 1, verifiedAfterIssue: 0 })
  expect(restored.relatedSignal(third)).toBeUndefined()
})
