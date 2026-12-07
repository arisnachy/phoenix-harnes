import type { Context } from '@phoenix-ai/cordis'
import type { CognitiveMemoryLayer, CognitiveMemoryRecord } from '@phoenix-ai/dsh-session-learning'

type Ledger = Pick<Context['learningMemory'], 'rememberCognitive' | 'timeline'>
type Query = NonNullable<Parameters<Ledger['timeline']>[0]>
type Lesson = Pick<Parameters<Ledger['rememberCognitive']>[0],
  'sessionId' | 'eventSeq' | 'summary' | 'sourceEventType' | 'occurredAt' | 'confidence' | 'importance' | 'projectId' | 'subject' | 'value'>

/**
 * Select lesson fields without exposing raw event bodies or changing provenance.
 * @param record - A durable cognitive record.
 * @returns The lesson data required for policy ranking and filtering.
 */
export function cognitiveRow(record: CognitiveMemoryRecord) {
  const { summary, sessionId, status, subject, value, projectId } = record
  const { occurredAt, sourceEventType } = record.provenance
  return {
    summary, sessionId, status, occurredAt, sourceEventType,
    ...(subject === undefined ? {} : { subject }),
    ...(value === undefined ? {} : { value }),
    ...(projectId === undefined ? {} : { projectId }),
  }
}

/**
 * Project the shared cognitive ledger into the adaptive and procedural lesson stores.
 * @param ledger - Host-owned service for versioned lessons and their source events.
 * @param layers - Memory layers chosen by the calling policy.
 * @returns The policy's narrow read/write seam without changing record ownership.
 */
export function createLessonMemoryStore(ledger: Ledger, layers: readonly CognitiveMemoryLayer[]) {
  return {
    timeline(query: Pick<Query, 'projectId' | 'sessionId' | 'includeHistory'> = {}) {
      const { projectId, sessionId, includeHistory } = query
      return ledger.timeline({
        ...(projectId === undefined ? {} : { projectId }),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(includeHistory === undefined ? {} : { includeHistory }),
      }).map(cognitiveRow)
    },
    async remember(input: Lesson): Promise<void> {
      const { sessionId, eventSeq, summary, sourceEventType, occurredAt, confidence, importance, projectId, subject, value } = input
      await ledger.rememberCognitive({
        sessionId, eventSeq, kind: 'lesson', layers, content: summary,
        summary, sourceEventType, occurredAt, confidence, importance,
        ...(subject === undefined ? {} : { subject }),
        ...(value === undefined ? {} : { value }),
        ...(projectId === undefined ? {} : { projectId }),
      })
    },
  }
}
