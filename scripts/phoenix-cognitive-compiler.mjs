import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const digest = text => createHash('sha256').update(text).digest('hex')
export const requiredDomains = [
  'identity', 'personality', 'memory', 'reasoning', 'tool-use',
  'no-unnecessary-tools', 'authorization', 'long-context', 'multilingual',
  'task-completion', 'recovery',
]

function paragraphs(text) {
  return text.split(/\n\n+/u).filter(part => part.trim().length > 0)
}

/** Build an offline candidate. Runtime/user data is never an eligible variant. */
export function compileCandidate(sections, variants = []) {
  if (!Array.isArray(sections) || sections.length === 0 || !Array.isArray(variants)) throw new Error('Invalid compiler input')
  const source = new Map()
  for (const section of sections) {
    if (typeof section.name !== 'string' || section.name.length === 0 || typeof section.text !== 'string'
      || source.has(section.name)) throw new Error('Invalid or duplicate source section')
    source.set(section.name, section)
  }
  const replacements = new Map()
  for (const variant of variants) {
    const section = source.get(variant.name)
    if (!section || section.kind !== 'authored' || replacements.has(variant.name)
      || variant.sourceSha256 !== digest(section.text) || typeof variant.text !== 'string'
      || variant.text.trim().length === 0 || variant.text.length >= section.text.length) {
      throw new Error('Stale, ineligible or non-compacting variant: ' + String(variant.name))
    }
    const original = paragraphs(section.text)
    const compact = paragraphs(variant.text)
    const covered = new Set()
    if (!Array.isArray(variant.mapping)) throw new Error('Missing source mapping')
    for (const entry of variant.mapping) {
      if (!Number.isInteger(entry.source) || entry.source < 0 || entry.source >= original.length
        || !Number.isInteger(entry.target) || entry.target < 0 || entry.target >= compact.length
        || entry.sourceSha256 !== digest(original[entry.source]) || covered.has(entry.source)) {
        throw new Error('Invalid paragraph coverage: ' + variant.name)
      }
      covered.add(entry.source)
    }
    if (covered.size !== original.length) throw new Error('Uncovered source paragraphs: ' + variant.name)
    replacements.set(variant.name, variant)
  }
  const candidate = sections.map(section => ({
    ...section, text: replacements.get(section.name)?.text ?? section.text,
  }))
  const full = sections.map(section => section.text).join('\n\n')
  const compact = candidate.map(section => section.text).join('\n\n')
  return { schemaVersion: 1, sourceSha256: digest(full), candidateSha256: digest(compact),
    originalChars: full.length, candidateChars: compact.length, sections: candidate,
    changedSections: [...replacements.keys()], applied: false }
}

/** Evidence is a release-review input, never a claim of universal semantic equivalence. */
export function reviewCandidate(candidate, evidence, expected) {
  const reasons = []
  if (candidate.changedSections.length === 0) reasons.push('no-compact-variant')
  if (evidence?.sourceSha256 !== candidate.sourceSha256
    || evidence?.candidateSha256 !== candidate.candidateSha256) reasons.push('prompt-digest-mismatch')
  for (const field of ['modelDigest', 'runtimeVersion', 'hardwareKey']) {
    if (typeof expected?.[field] !== 'string' || !expected[field].trim()
      || evidence?.[field] !== expected[field]) reasons.push(field + '-mismatch')
  }
  const cases = Array.isArray(evidence?.cases) ? evidence.cases : []
  const ids = new Set()
  for (const sample of cases) {
    if (typeof sample.id !== 'string' || !sample.id.trim() || ids.has(sample.id)
      || !requiredDomains.includes(sample.domain)
      || !Array.isArray(sample.baseline) || !Array.isArray(sample.candidate)
      || sample.baseline.length < 3 || sample.baseline.length !== sample.candidate.length
      || !sample.baseline.every(value => value === true)
      || !sample.candidate.every(value => value === true)) reasons.push('case-failed-or-invalid:' + String(sample.id))
    ids.add(sample.id)
  }
  for (const domain of requiredDomains) if (!cases.some(sample => sample.domain === domain)) reasons.push('missing-domain:' + domain)
  for (const key of ['baselineTokens', 'candidateTokens', 'baselineColdTtftMs', 'candidateColdTtftMs',
    'baselineWarmTtftMs', 'candidateWarmTtftMs']) {
    if (!Number.isFinite(evidence?.[key]) || evidence[key] <= 0) reasons.push('invalid-measurement:' + key)
  }
  if (!(evidence?.candidateTokens < evidence?.baselineTokens)) reasons.push('no-token-reduction')
  if (!(evidence?.candidateColdTtftMs < evidence?.baselineColdTtftMs)) reasons.push('no-cold-improvement')
  if (!(evidence?.candidateWarmTtftMs <= evidence?.baselineWarmTtftMs)) reasons.push('warm-regression')
  return { eligibleForReview: reasons.length === 0, reasons, applied: false }
}

async function main() {
  const [, , inputPath, outputPath] = process.argv
  if (!inputPath || !outputPath || inputPath === outputPath) throw new Error('Usage: node scripts/phoenix-cognitive-compiler.mjs INPUT.json CANDIDATE.json')
  const input = JSON.parse(await readFile(inputPath, 'utf8'))
  const candidate = compileCandidate(input.sections, input.variants)
  const review = reviewCandidate(candidate, input.evidence, input.expected)
  await writeFile(outputPath, JSON.stringify({ ...candidate, review }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ originalChars: candidate.originalChars, candidateChars: candidate.candidateChars, ...review }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : 'Compiler failed'); process.exitCode = 1 })
}
