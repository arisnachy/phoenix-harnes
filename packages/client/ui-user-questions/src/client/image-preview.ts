import type { SessionFace } from '@phoenix-ai/dsh-client-runtime/client'
import { isQuestionImageId, isQuestionImageReference } from '@phoenix-ai/dsh-user-questions/types'

export type QuestionPreviewLoader = (attachmentId: string) => Promise<Blob>

function hasRasterSignature(data: Uint8Array, mediaType: string): boolean {
  const begins = (...expected: number[]): boolean => expected.every((byte, index) => data[index] === byte)
  if (mediaType === 'image/png') return begins(137, 80, 78, 71, 13, 10, 26, 10)
  if (mediaType === 'image/jpeg') return begins(255, 216, 255)
  return mediaType === 'image/webp' && begins(82, 73, 70, 70) && data[8] === 87
    && data[9] === 69 && data[10] === 66 && data[11] === 80
}

/** Read only through the current session's existing authenticated attachment RPC.
 * @param session - Bound session belonging to the pending question.
 * @param attachmentId - Verified opaque image id, never a path or URL.
 * @returns A bounded immutable raster Blob for a browser-owned URL.
 */
export async function readQuestionPreview(session: Pick<SessionFace, 'readAttachment'>, attachmentId: string): Promise<Blob> {
  if (!isQuestionImageId(attachmentId)) throw Error('Invalid question image reference.')
  const result = await session.readAttachment(attachmentId as Parameters<SessionFace['readAttachment']>[0])
  if (!result.ok) throw Error('Question image unavailable.')
  const { attachment, data } = result.value
  if (!isQuestionImageReference(attachment) || attachment.attachmentId !== attachmentId
    || !(data instanceof Uint8Array) || data.byteLength !== attachment.bytes
    || !hasRasterSignature(data, attachment.mediaType)) throw Error('Question image metadata did not verify.')
  const bytes = Uint8Array.from(data)
  return new Blob([bytes.buffer], { type: attachment.mediaType })
}
