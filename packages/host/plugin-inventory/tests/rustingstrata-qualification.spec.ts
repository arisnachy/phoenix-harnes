import { expect, it } from 'vitest'
import { qualifyRustingStrata, type QualificationInput } from '../src/local-model/rustingstrata-qualification.js'

const system = { artifact: 'a'.repeat(64), hardware: 'b'.repeat(64), profile: 'c'.repeat(64), version: '1.8.5' }
function evidence(): QualificationInput {
  const baseline = { ...system, version: '0.2.32' }
  return { candidate: system, baseline, minimumMedianDecode: 80, pairs: (['short', 'long', 'tools'] as const).flatMap(kind =>
    [1, 2, 3].map((round) => {
      const common = { contextDigest: String(round).repeat(64), userTask: kind + String(round),
        desktop: true, stable: true, complete: true, fullContext: true,
        normalizedToolsVerified: kind === 'tools', quality: 0.9, tailSkip: 0,
        omittedExperts: false, gpu: true, ttftMs: 180 }
      return { kind, baseline: { ...common, identity: baseline, decode: 55 },
        candidate: { ...common, identity: system, decode: 81 } }
    })) }
}
it('allows promotion only for matched, complete real-desktop evidence', () => {
  expect(qualifyRustingStrata(evidence())).toEqual({ promote: true })
})
it('preserves the stable profile when required evidence is missing or unmatched', () => {
  const input = evidence()
  expect(qualifyRustingStrata({ ...input, pairs: [] }).promote).toBe(false)
  const pair = input.pairs[0]
  if (!pair) throw new Error('fixture requires a pair')
  expect(qualifyRustingStrata({ ...input, pairs: [{ ...pair, candidate: { ...pair.candidate, contextDigest: 'e'.repeat(64) } }, ...input.pairs.slice(1)] }).promote).toBe(false)
})
it('preserves the stable profile on quality, GPU, tool, TTFT, or decode regression', () => {
  for (const patch of [{ quality: 0.8 }, { gpu: false }, { normalizedToolsVerified: false }, { ttftMs: 240 },
    { decode: 58 }, { decode: 80 }]) {
    const input = evidence()
    expect(qualifyRustingStrata({ ...input, pairs: input.pairs.map(pair => ({
      ...pair, candidate: { ...pair.candidate, ...patch },
    })) }).promote).toBe(false)
  }
})

it('does not impose the RTX 3060 target on unrelated qualified hardware', () => {
  const { minimumMedianDecode: _target, ...input } = evidence()
  expect(qualifyRustingStrata({ ...input, pairs: input.pairs.map(pair => ({
    ...pair, candidate: { ...pair.candidate, decode: 70 },
  })) })).toEqual({ promote: true })
})

it('rejects unsupported identities and benchmarks comparing different hardware or model artifacts', () => {
  const input = evidence()
  for (const baseline of [
    { ...input.baseline, version: 'unknown' },
    { ...input.baseline, profile: 'unknown' },
    { ...input.baseline, hardware: 'd'.repeat(64) },
    { ...input.baseline, artifact: 'e'.repeat(64) },
  ]) {
    expect(qualifyRustingStrata({ ...input, baseline })).toEqual({ promote: false, reason: 'identity' })
  }
})

it.each([0, -1, NaN, Infinity])('rejects the invalid exclusive decode target %s', (minimumMedianDecode) => {
  expect(qualifyRustingStrata({ ...evidence(), minimumMedianDecode })).toEqual({ promote: false, reason: 'evidence' })
})

it('averages both middle observations for even-sized release evidence', () => {
  const input = evidence()
  const short = input.pairs[0]
  if (!short) throw new Error('fixture requires a pair')
  const pairs = [
    ...input.pairs,
    {
      ...short,
      candidate: { ...short.candidate, userTask: 'short4' },
      baseline: { ...short.baseline, userTask: 'short4' },
    },
  ].map((pair, index) => ({
    ...pair,
    candidate: {
      ...pair.candidate,
      decode: [56, 58, 64, 78, 80, 84, 86, 88, 90, 82][index] ?? pair.candidate.decode,
    },
  }))
  expect(qualifyRustingStrata({ ...input, pairs })).toEqual({ promote: true })
  expect(qualifyRustingStrata({ ...input, pairs, minimumMedianDecode: 81 })).toEqual({
    promote: false,
    reason: 'performance',
  })
})
