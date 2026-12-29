import type { HardnessArtifactValue } from '../artifact.ts'
import { isRecord, type JsonRecord } from './visual-value.ts'

interface DeliveryVisual {
  readonly id: string
  readonly title: string
  readonly data: JsonRecord
}
interface DeliveryDocument {
  readonly document: string
  readonly visuals: readonly DeliveryVisual[]
}

/** Only the native immutable delivery envelope and nonexecutable chart/table forms. */
export function deliveryDocument(id: string, mime: string, data: HardnessArtifactValue, executable: boolean): DeliveryDocument | undefined {
  if (executable || !/^delivery-[0-9a-f-]{36}-[1-9][0-9]*$/u.test(id)) return undefined
  if (mime === 'text/plain' && typeof data === 'string') return { document: data, visuals: [] }
  if (mime !== 'application/vnd.phoenix.delivery+json' || !isRecord(data) || typeof data.document !== 'string'
    || !Array.isArray(data.visuals) || data.visuals.length > 6) return undefined
  const visuals: DeliveryVisual[] = []
  for (const item of data.visuals) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id.startsWith('phoenix-visual:')
      || typeof item.title !== 'string' || !isRecord(item.data)
      || !['chart', 'table'].includes(String(item.data.visualType))) return undefined
    visuals.push({ id: item.id, title: item.title, data: item.data })
  }
  return { document: data.document, visuals }
}
