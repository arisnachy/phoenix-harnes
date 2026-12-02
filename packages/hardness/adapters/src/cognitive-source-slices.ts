/** UTF-8 input partitioning for the HARDNESS hierarchy of source analyses. */

/** An analyzed unit with a stable reference to the original caller-supplied source. */
export interface CognitiveSourceSlice {
  readonly id: string
  readonly sourceId: string
  readonly content: string
}

const MAX_ANALYSIS_SLICES = 6

/**
 * Partition authorized source text at code-point boundaries.
 * @param sources - Validated nonempty sources with distinct IDs and supplied text.
 * @param sliceBytes - Validated UTF-8 size limit for one analysis fragment.
 * @returns Ordered fragments with source IDs and lossless per-source text.
 * @throws If the complete source set exceeds the analysis inference bound.
 */
export function sliceCognitiveSources(
  sources: readonly { id: string; content: string }[],
  sliceBytes: number,
): CognitiveSourceSlice[] {
  const slices: CognitiveSourceSlice[] = []
  for (const source of sources) {
    let chunk = ''
    let bytes = 0
    let index = 1
    const append = () => {
      if (slices.length === MAX_ANALYSIS_SLICES) {
        throw new Error('COGNITIVE_FRAGMENT_LIMIT: provide fewer source bytes or use a larger slice')
      }
      slices.push({ id: `${source.id}#${index}`, sourceId: source.id, content: chunk })
      index += 1
      chunk = ''
      bytes = 0
    }
    for (const character of source.content) {
      const characterBytes = Buffer.byteLength(character)
      if (bytes + characterBytes > sliceBytes) append()
      chunk += character
      bytes += characterBytes
    }
    append()
  }
  return slices
}
