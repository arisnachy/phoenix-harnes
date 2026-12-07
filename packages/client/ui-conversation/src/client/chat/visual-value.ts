/** Object-shaped visual data; arrays are handled separately by the renderers. */
export type JsonRecord = Readonly<Record<string, unknown>>

/**
 * Recognize object-shaped visual data at the runtime boundary.
 * @param value - Candidate value, before narrowing its type.
 * @returns Whether the value is a non-null, non-array object.
 */
export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Format chart labels and artifact cells without throwing on non-JSON values.
 * @param value - Raw label or cell value.
 * @returns A display string, empty for undefined or a placeholder if serialization fails.
 */
export function display(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    const rendered: unknown = JSON.stringify(value)
    return typeof rendered === 'string' ? rendered : '[unprintable value]'
  } catch {
    return '[unprintable value]'
  }
}
