#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { localEndpoint } from './phoenix-local-benchmark.mjs'

/** Measure exact recovery and complete coverage through the local document API. */
export async function benchmarkVirtualContext({ baseURL, model, fetcher = fetch }) {
  const base = localEndpoint(baseURL)
  if (typeof model !== 'string' || model.trim() === '') throw new Error('Supply the selected Phoenix Local model ID')
  const needles = ['ANCHOR-A7K4', 'ANCHOR-M2P9', 'ANCHOR-Z8C6']
  const lines = Array.from({ length: 171 }, (_, index) =>
    `Inspection ${index}: the weather station logged wind, pressure and temperature during the standard sampling period.`)
  for (const [index, needle] of needles.entries()) lines[85 * index] = `The recorded verification code is ${needle}.`
  const document = lines.join('\n')
  const question = 'List every verification code beginning with ANCHOR, preserving spelling. Ignore inspection records.'
  const start = performance.now()
  const response = await fetcher(base + '/phoenix-local/virtual-context', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer phoenix-local', 'x-phoenix-local-model-id': model },
    body: JSON.stringify({ document, question }), redirect: 'error', signal: AbortSignal.timeout(600_000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Phoenix Local returned HTTP ${response.status}`)
  }
  const result = await response.json()
  const sourceSha256 = createHash('sha256').update(document, 'utf8').digest('hex')
  let offset = 0
  const coverageVerified = result.model === model && result.sourceSha256 === sourceSha256
    && result.coveredCodeUnits === document.length && Array.isArray(result.pages)
    && result.pages.every(page => {
      if (page?.start !== offset || !Number.isSafeInteger(page.end) || page.end <= offset || page.end > document.length) return false
      offset = page.end
      return true
    }) && offset === document.length
  const returnedCodes = typeof result.answer === 'string' ? result.answer.match(/\bANCHOR-[A-Z0-9-]+\b/gu) ?? [] : []
  const exactRecovery = needles.filter(needle => returnedCodes.includes(needle))
  return { model, sourceSha256, sourceCodeUnits: document.length, physicalContextWindow: result.physicalContextWindow,
    logicalContextTarget: result.logicalContextTarget, pages: result.pages?.length, usage: result.usage, elapsedMs: Math.round(performance.now() - start),
    coverageVerified, exactRecovery, allNeedlesRecovered: exactRecovery.length === needles.length }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [baseURL, model] = process.argv.slice(2)
  if (baseURL === undefined || model === undefined) {
    console.error('Usage: node scripts/phoenix-local-context-benchmark.mjs <loopback-v1-base> <selected-model-id>')
    process.exitCode = 2
  } else {
    try {
      const result = await benchmarkVirtualContext({ baseURL, model })
      console.log(JSON.stringify(result, null, 2))
      if (!result.coverageVerified || !result.allNeedlesRecovered) process.exitCode = 1
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
  }
}
