import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { judgeGoalCompletion } from '../src/judge.ts'
import { goalDeliveryEvidence } from '../src/delivery-evidence.ts'

const objective = 'Publish two visible versions and close live delivery.'
const goalId = 'goal-qa', id = 'delivery-qa'
const content = 'Original guide with an observed table. PRIVATE CONTENT SENTINEL'
const sha = createHash('sha256').update(content).digest('hex')
function event<T>(type: string, seq: number, data: T) { return { type, seq, data } }
function call(name: string, seq: number, callId: string) { return event('tool/call', seq, { name, callId }) }
function receipt(seq: number, callId: string, version: number, state: string, artifact = false) {
  return event('tool/result', seq, {
    message: { source: { kind: 'tool', callId }, content: [{ type: 'tool-result', toolCallId: callId, isError: false,
      content: [{ type: 'text', text: JSON.stringify({ id, goalId, version, state, ...(artifact ? { sha256: sha } : {}) }) }] }] },
    ...(artifact ? { meta: { artifact: { id: 'delivery-'+id+'-'+String(version), mime: 'text/plain', executable: false, data: content } } } : {}),
  })
}
function delivery(seq: number, version: number, closed: boolean, snapshot = false) {
  return event('hardness/delivery', seq, { id, goalId, version, closed, deadline: 9999999999999,
    ...(snapshot ? { snapshot: { title: 'Guide', content, sha256: sha } } : {}) })
}
function fixture() {
  return [event('goal/change', 1, { operation: 'create', goal: { id: goalId, revision: 1, objective } }),
    call('ld_begin', 2, 'begin'), delivery(3, 0, false), receipt(4, 'begin', 0, 'active'),
    call('ld_publish', 5, 'v1'), delivery(6, 1, false, true), receipt(7, 'v1', 1, 'active', true),
    call('ld_publish', 8, 'v2'), delivery(9, 2, false, true), receipt(10, 'v2', 2, 'active', true),
    call('ld_done', 11, 'done'), delivery(12, 2, true), receipt(13, 'done', 2, 'closed'),
    event('assistant/chunk', 14, { chunk: { type: 'reasoning-delta', text: 'PRIVATE REASONING SENTINEL' } })]
}

describe('goal live delivery receipts', () => {
  it('independently binds ordered native publications and close to the current goal without leaking document or thinking', () => {
    const evidence = goalDeliveryEvidence(fixture(), objective)
    expect(evidence).toMatchObject({ goalId, revision: 1, deliveries: [{ id, beginReceipt: true, closed: true,
      closeReceipt: true, contiguous: true, versions: [
        { version: 1, sha256: sha, nativeArtifact: true }, { version: 2, sha256: sha, nativeArtifact: true },
      ] }] })
    expect(JSON.stringify(evidence)).not.toContain('PRIVATE')
  })
  it('gives trusted receipts only to execution and final review, never to blind design', async () => {
    const prompts = new Map<string, string>()
    const start = vi.fn(async (_name: string, request: { label: string; prompt: unknown }) => {
      prompts.set(request.label, JSON.stringify(request.prompt))
      return {
        result: Promise.resolve({ output: [], stopReason: 'completed' as const,
          structured: request.label === 'goal-adversarial-test-design'
            ? { cases: [{ name: 'receipt integrity', purpose: 'Check native version order.' }] }
            : { verdict: 'needs_changes', summary: 'Test fixture remains intentionally blocked.', findings: [], required_changes: [] } }),
        dispose: async () => {},
      }
    })
    await judgeGoalCompletion({
      subagents: { getProvider: () => ({ capabilities: { outputSchema: true, toolFilter: true } }) as never, start: start as never },
      provider: 'spawn', parent: { options: {}, session: { events: fixture(), seq: 14, append: vi.fn() } } as never,
      objective, round: 1, signal: new AbortController().signal,
    })
    expect(prompts.get('goal-adversarial-test-design')).not.toContain('delivery-qa')
    for (const label of ['goal-adversarial-tester', 'goal-completion-judge']) {
      const prompt = prompts.get(label)
      expect(prompt).toContain('Host-recorded live delivery receipts')
      expect(prompt).toContain(sha)
      expect(prompt).toContain('nativeArtifact')
      expect(prompt).not.toContain('PRIVATE')
      expect(prompt).toContain('not a prerequisite')
    }
  })
  it('preserves unchanged objective receipts across pause/resume but rejects evidence before the latest edit', () => {
    const paused = [...fixture(), event('goal/change', 15, { operation: 'pause', goal: { id: goalId, revision: 2, objective } })]
    expect(goalDeliveryEvidence(paused, objective)).toMatchObject({ revision: 2, objectiveRevision: 1,
      deliveries: [{ closed: true, closeReceipt: true }] })
    const edited = [...paused, event('goal/change', 16, { operation: 'edit', goal: { id: goalId, revision: 3, objective } })]
    expect(goalDeliveryEvidence(edited, objective)).toBeUndefined()
  })
  it('does not treat a fabricated artifact payload or an unrelated tool result as a publication', () => {
    const fakePayload = fixture().map(row => row.seq === 10 ? event('tool/result', 10, {
      ...receipt(10, 'v2', 2, 'active', true).data,
      meta: { artifact: { id: 'delivery-'+id+'-2', mime: 'text/plain', executable: false, data: 'unverified contents' } },
    }) : row)
    expect(goalDeliveryEvidence(fakePayload, objective)).toMatchObject({ deliveries: [{ versions: [
      { version: 1, nativeArtifact: true }, { version: 2, nativeArtifact: false },
    ] }] })
    const wrongTool = fixture().map(row => row.seq === 8 ? call('pwsh', 8, 'v2') : row)
    expect(goalDeliveryEvidence(wrongTool, objective)).toMatchObject({ deliveries: [{ versions: [
      { version: 1, nativeArtifact: true }, { version: 2, nativeArtifact: false },
    ] }] })
  })
  it('does not certify missing or foreign native receipts or an altered snapshot hash', () => {
    const rows = fixture().filter(row => row.seq !== 10)
    expect(goalDeliveryEvidence(rows, objective)).toMatchObject({ deliveries: [{ versions: [
      { version: 1, nativeArtifact: true }, { version: 2, nativeArtifact: false },
    ] }] })
    const tampered = fixture().map(row => row.seq === 9 ? event('hardness/delivery', 9, { id, goalId, version: 2, closed: false,
      deadline: 9999999999999, snapshot: { title: 'Guide', content: 'altered', sha256: sha } }) : row)
    expect(goalDeliveryEvidence(tampered, objective)).toMatchObject({ deliveries: [{ contiguous: false }] })
    expect(goalDeliveryEvidence([...fixture(), event('goal/change', 15, { operation: 'create', goal: { id: 'foreign', revision: 1, objective } })], objective)).toBeUndefined()
    expect(goalDeliveryEvidence([...fixture(), event('goal/change', 15, { operation: 'clear' })], objective)).toBeUndefined()
  })
})
