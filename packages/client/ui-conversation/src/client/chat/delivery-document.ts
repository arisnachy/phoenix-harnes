import type { HardnessArtifactValue } from '../artifact.ts'
import { isRecord, type JsonRecord } from './visual-value.ts'

interface DeliveryVisual {
  readonly id: string
  readonly title: string
  readonly data: JsonRecord
  readonly caption?: string
  readonly source?: string
  readonly note?: string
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
    if (!isRecord(item) || typeof item.id !== 'string'
      || typeof item.title !== 'string' || !isRecord(item.data)
      || !['chart', 'table', 'image'].includes(String(item.data.visualType))) return undefined
    if (item.data.visualType === 'image') {
      const a = item.data.attachment
      if (!isRecord(a) || a.attachmentId !== item.id || typeof a.bytes !== 'number' || a.bytes <= 0
        || typeof a.width !== 'number' || a.width <= 0 || typeof a.height !== 'number' || a.height <= 0
        || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(a.mediaType))) return undefined
    } else if (!item.id.startsWith('phoenix-visual:')) return undefined
    visuals.push({ id: item.id, title: item.title, data: item.data,
      ...(typeof item.caption === 'string' ? { caption: item.caption } : {}),
      ...(typeof item.source === 'string' ? { source: item.source } : {}),
      ...(typeof item.note === 'string' ? { note: item.note } : {}),
    })
  }
  return { document: data.document, visuals }
}

/** Presentation only; the original archived document bytes remain unchanged. */
export function deliveryDisplayText(document: string, hasVisuals: boolean): string {
  if (!hasVisuals) return document
  let fence: string | undefined
  return document.split('\n').filter((line) => {
    const marker = /^\s{0,3}([\x60~]{3,})/u.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined
      return true
    }
    return fence !== undefined || !/^\s*!\[[^\]\r\n]+\]\s*$/u.test(line)
  }).join('\n')
}
export function deliveryCaption(value: string): string {
  return value.replace(/^(?:figura|figure|gr[aá]fico|chart|tabla|table)\s+\d+\s*[.:)\-]\s*/iu, '')
}
