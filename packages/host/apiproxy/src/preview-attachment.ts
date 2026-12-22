/** Only trusted preview event objects may carry a singular attachment block.
 * Model-visible content elsewhere remains array-only. An assembly status never
 * grants media access. The caller must already resolve the owning session log.
 */
export function previewAttachmentContent(event: unknown): readonly unknown[] {
  if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'tool/media-preview'
    || !('data' in event) || !event.data || typeof event.data !== 'object') return []
  const data = event.data as { callId?: unknown; kind?: unknown; content?: unknown; ordinal?: unknown; total?: unknown }
  if (typeof data.callId !== 'string' || !data.callId || !Number.isInteger(data.total)
    || typeof data.total !== 'number' || data.total < 1 || data.total > 240
    || !Number.isInteger(data.ordinal) || typeof data.ordinal !== 'number'
    || !data.content || typeof data.content !== 'object' || Array.isArray(data.content)) return []
  const block = data.content as { type?: unknown; attachment?: unknown }
  if (!block.attachment || typeof block.attachment !== 'object' || Array.isArray(block.attachment)) return []
  const ref = block.attachment as { mediaType?: unknown; attachmentId?: unknown; bytes?: unknown }
  if (typeof ref.attachmentId !== 'string' || !ref.attachmentId || !Number.isSafeInteger(ref.bytes)
    || typeof ref.bytes !== 'number' || ref.bytes <= 0 || ref.bytes > 24_000_000) return []
  if (data.kind === 'reference' && data.ordinal === 0 && block.type === 'image' && ref.mediaType === 'image/png') return [block]
  if ((data.kind === 'accepted' || data.kind === 'candidate') && data.ordinal >= 1 && data.ordinal <= data.total
    && block.type === 'file' && ref.mediaType === 'video/mp4') return [block]
  return []
}
