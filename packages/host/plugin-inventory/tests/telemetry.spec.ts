import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TokenTelemetryCollector } from '../src/telemetry.ts'

const telemetryEvents: EventEmitter = process
const roots: string[] = []
const instances: TokenTelemetryCollector[] = []

afterEach(async () => {
  await Promise.all(instances.splice(0).map(async instance => instance.dispose()))
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('Settings token telemetry collector', () => {
  it('records one input and its corresponding provider usage without storing private content', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phoenix-telemetry-'))
    roots.push(folder)
    const collector = new TokenTelemetryCollector(join(folder, 'nested', 'usage.json'))
    instances.push(collector)
    expect(collector.snapshot().records).toHaveLength(0)

    telemetryEvents.emit('phoenix:telemetry:input', {
      id: 'request-1',
      at: Date.now(),
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: 'high',
      systemChars: 1000,
      reusedSystemPrefixChars: 620,
      schemaChars: 180,
      historyChars: 3000,
      humanChars: 100,
      assistantChars: 700,
      toolResultChars: 400,
      runtimeContextChars: 120,
      otherHistoryChars: 1680,
      messageCount: 4,
      toolCount: 3,
      approximateInputTokens: 1045,
      text: 'SHOULD_NEVER_BE_STORED',
      secret: 'SHOULD_NEVER_BE_STORED',
    })
    telemetryEvents.emit('phoenix:telemetry:usage', {
      id: 'request-1', inputTokens: 927, outputTokens: 148,
      cacheReadTokens: 500, reasoningTokens: 70,
      prompt: 'SHOULD_NEVER_BE_STORED',
    })
    const record = collector.snapshot().records[0]
    expect(record).toMatchObject({ provider: 'openai-codex', model: 'gpt-6-luna',
      inputTokens: 927, outputTokens: 148, cacheReadTokens: 500, systemChars: 1000, reusedSystemPrefixChars: 620 })
    expect(JSON.stringify(collector.snapshot())).not.toContain('SHOULD_NEVER_BE_STORED')
    expect(JSON.stringify(collector.snapshot())).not.toContain('request-1')

    await collector.setEnabled(false)
    telemetryEvents.emit('phoenix:telemetry:input', { id: 'other', at: Date.now(), model: 'other' })
    expect(collector.snapshot().records).toHaveLength(1)
    const persisted = await readFile(join(folder, 'nested', 'usage.json'), 'utf8')
    expect(persisted).not.toContain('SHOULD_NEVER_BE_STORED')
    expect((JSON.parse(persisted) as { enabled: boolean }).enabled).toBe(false)

    await collector.clear()
    expect(collector.snapshot().records).toHaveLength(0)
    expect(collector.snapshot().enabled).toBe(false)
  })

  it('retains local performance and native timings without storing prompts or inferring request joins', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phoenix-performance-'))
    roots.push(folder)
    const filename = join(folder, 'usage.json')
    const collector = new TokenTelemetryCollector(filename)
    instances.push(collector)
    telemetryEvents.emit('phoenix:telemetry:input', {
      id: 'local-1', at: 10, provider: 'phoenix-local', model: 'bonsai',
      turn: 1, step: 1, contextWindow: 8192, residentContextWindow: 8192,
      modelHistoryChars: 100, modelRuntimeContextChars: 80, historyMetadataChars: 200, approximateModelInputTokens: 125,
      largestSystemSections: 'deployment:persona=221176;tool:voice=100',
      reusedHistoryPrefixChars: 0, reusedSchemaPrefixChars: 100,
      prompt: 'PRIVATE',
    })
    telemetryEvents.emit('phoenix:telemetry:usage', {
      id: 'local-1', stepPreparationMs: 12, requestBuildMs: 8, firstTextMs: 1500,
      firstChunkMs: 0, streamMs: 2400, streamOutcome: 'completed',
      cacheReadTokens: 3409, inputTokens: 30, failureCode: 'PRIVATE: invalid',
      summaryRequested: 3, summaryEmitted: 1, summaryRejected: 1, summaryPendingAtClose: 1, summaryFirstMs: 3220,
      summarySample: 'PRIVATE REASONING', summaryObservedChunks: 114, summaryUnavailable: 0,
    })
    telemetryEvents.emit('phoenix:telemetry:input', { id: 'local-2', at: 11, provider: 'phoenix-local', model: 'bonsai' })
    telemetryEvents.emit('phoenix:telemetry:usage', {
      id: 'local-2', streamOutcome: 'error', failureCode: 'TIMEOUT', streamMs: 120000,
      firstTextMs: -1, requestBuildMs: Number.NaN,
    })
    for (const invalid of [null, { at: -1, metrics: {} }, { at: 1, metrics: null }]) {
      telemetryEvents.emit('phoenix:telemetry:native', invalid)
    }
    const native = { at: 12, model: 'bonsai', metrics: {
      inputTokens: 3439, cachedPromptTokens: 3409, prefillMs: 1554, loadMs: 5, firstVisibleMs: 1586,
      prompt: 'PRIVATE', extraCounter: 1, decodeMs: -1,
    } }
    telemetryEvents.emit('phoenix:telemetry:native', native)
    expect(collector.snapshot().records[0]).toMatchObject({ streamOutcome: 'error', failureCode: 'TIMEOUT', streamMs: 120000 })
    expect(collector.snapshot().records[0]?.firstTextMs).toBeUndefined()
    expect(collector.snapshot().records[1]).toMatchObject({
      turn: 1, contextWindow: 8192, firstChunkMs: 0, stepPreparationMs: 12, requestBuildMs: 8,
      firstTextMs: 1500, cacheReadTokens: 3409, inputTokens: 30, reusedSchemaPrefixChars: 100,
      summaryRequested: 3, summaryEmitted: 1, summaryRejected: 1, summaryPendingAtClose: 1,
      summaryFirstMs: 3220, summaryObservedChunks: 114, summaryUnavailable: 0,
      modelHistoryChars: 100, modelRuntimeContextChars: 80, historyMetadataChars: 200, approximateModelInputTokens: 125,
      largestSystemSections: 'deployment:persona=221176;tool:voice=100',
    })
    expect(collector.snapshot().nativeRequests).toEqual([{ at: 12, model: 'bonsai', metrics: {
      inputTokens: 3439, cachedPromptTokens: 3409, prefillMs: 1554, loadMs: 5, firstVisibleMs: 1586,
    } }])
    for (let i = 0; i < 601; i++) {
      telemetryEvents.emit('phoenix:telemetry:native', { ...native, at: 13 + i })
    }
    expect(collector.snapshot().nativeRequests).toHaveLength(600)
    await collector.setEnabled(false)
    telemetryEvents.emit('phoenix:telemetry:native', native)
    expect(collector.snapshot().nativeRequests?.[0]?.at).toBe(613)
    const persisted = await readFile(filename, 'utf8')
    expect(persisted).not.toContain('PRIVATE')
    const restarted = new TokenTelemetryCollector(filename)
    instances.push(restarted)
    expect(restarted.snapshot().nativeRequests).toHaveLength(600)
    expect(restarted.snapshot().records[0]?.failureCode).toBe('TIMEOUT')
    await restarted.clear()
    expect(restarted.snapshot().nativeRequests).toEqual([])
  })

  it('records and clears sanitized learning metadata and reads worker metrics', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phoenix-telemetry-'))
    roots.push(folder)
    const filename = join(folder, 'usage.json')
    const training = join(folder, 'training.json')
    const collector = new TokenTelemetryCollector(filename, training)
    instances.push(collector)
    telemetryEvents.emit('phoenix:telemetry:learning', { at: 10, action: 'recorded', procedural: true, text: 'SECRET' })
    telemetryEvents.emit('phoenix:telemetry:learning', { at: 20, action: 'invalid', procedural: false })
    expect(collector.snapshot().learning).toEqual([{ at: 10, action: 'recorded', procedural: true }])
    await writeFile(training, JSON.stringify({ at: 20, state: 'completed', step: 2, totalSteps: 2, evalLoss: 0.5, secret: 'SECRET' }))
    expect(collector.snapshot().training).toEqual({ at: 20, state: 'completed', step: 2, totalSteps: 2, evalLoss: 0.5 })
    await collector.setEnabled(false)
    expect(collector.snapshot().training).toBeUndefined()
    telemetryEvents.emit('phoenix:telemetry:learning', { at: 30, action: 'reinforced', procedural: false })
    expect(collector.snapshot().learning).toHaveLength(1)
    expect(await readFile(filename, 'utf8')).not.toContain('SECRET')
    await collector.clear()
    expect(collector.snapshot().learning).toEqual([])
  })

  it('shows measured model history without leaking unrecognized fields', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phoenix-telemetry-'))
    roots.push(folder)
    const collector = new TokenTelemetryCollector(join(folder, 'usage.json'), join(folder, 'local-training.json'))
    instances.push(collector)
    const receipt = {
      at: 20, state: 'completed', step: 4, totalSteps: 4,
      runId: 'a'.repeat(32), configId: 'b'.repeat(64), model: 'Qwen-32B',
      backend: 'airllm', curve: [{ step: 1, loss: 2.3 }, { step: 9, loss: 0.1 }],
      contractCases: 8, baselineContractPass: 2, candidateContractPass: 9,
      trainedTokens: 300, trainingSeconds: 15, prompt: 'PRIVATE',
    }
    await writeFile(join(folder, 'local-training-history.json'), JSON.stringify([receipt]))
    const history = collector.snapshot().trainingHistory
    expect(history).toHaveLength(1)
    expect(history?.[0]).toMatchObject({
      model: 'Qwen-32B', trainedTokens: 300, trainingSeconds: 15,
      curve: [{ step: 1, loss: 2.3 }], baselineContractPass: 2, contractCases: 8,
    })
    expect(history?.[0]?.candidateContractPass).toBeUndefined()
    expect(JSON.stringify(history)).not.toContain('PRIVATE')
  })

  it('restores bounded sanitized records and discards malformed persisted data', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phoenix-telemetry-'))
    roots.push(folder)
    const filename = join(folder, 'usage.json')
    const training = join(folder, 'local-training.json')
    const input = {
      id: 'valid', at: 10, provider: 'test provider!', model: 'local/model',
      reasoningEffort: 'low', inputTokens: 10, outputTokens: 2, cacheReadTokens: 1,
      cacheWriteTokens: 2, reasoningTokens: 3, reusedSystemPrefixChars: 5,
    }
    await writeFile(filename, JSON.stringify({
      enabled: true,
      records: [null, { id: 1 }, { id: 'negative', at: -1 }, input],
      learning: [null, { at: -1, action: 'recorded', procedural: false },
        { at: 10, action: 'reinforced', procedural: false }],
    }))
    const collector = new TokenTelemetryCollector(filename, training)
    instances.push(collector)
    expect(collector.snapshot().records).toEqual([expect.objectContaining({
      provider: 'testprovider', model: 'local/model', inputTokens: 10, outputTokens: 2,
      cacheWriteTokens: 2, reasoningTokens: 3,
    })])
    expect(collector.snapshot().learning).toEqual([{ at: 10, action: 'reinforced', procedural: false }])
    for (const invalid of [null, { id: 5 }, { id: 'x'.repeat(101), at: 1 },
      { id: 'bad', at: -1 }, { id: 'bad', at: 1.1 }]) {
      telemetryEvents.emit('phoenix:telemetry:input', invalid)
    }
    for (const invalid of [null, { id: 7 }, { id: 'missing', inputTokens: 9 }]) {
      telemetryEvents.emit('phoenix:telemetry:usage', invalid)
    }
    expect(collector.snapshot().records).toHaveLength(1)
    for (let index = 0; index < 605; index++) {
      telemetryEvents.emit('phoenix:telemetry:input', { id: String(index), at: index })
      telemetryEvents.emit('phoenix:telemetry:learning', { at: index, action: 'recorded', procedural: true })
    }
    expect(collector.snapshot().records).toHaveLength(600)
    expect(collector.snapshot().learning).toHaveLength(600)
    expect(collector.snapshot().learning?.[0]?.at).toBe(604)
    await collector.setEnabled(false)
    telemetryEvents.emit('phoenix:telemetry:usage', { id: '604', inputTokens: 99 })
    expect(collector.snapshot().records[0]?.inputTokens).toBeUndefined()
  })

  it('rejects malformed and oversized training receipts without hiding valid measurements', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phoenix-telemetry-'))
    roots.push(folder)
    const training = join(folder, 'local-training.json')
    const history = join(folder, 'local-training-history.json')
    const collector = new TokenTelemetryCollector(join(folder, 'usage.json'), training)
    instances.push(collector)
    const base = { at: 10, state: 'completed', step: 4, totalSteps: 4 }
    for (const invalid of [null, { ...base, at: -1 }, { ...base, state: 'invalid' },
      { ...base, step: 5 }, { ...base, totalSteps: 2.5 }, { ...base, step: -1 }]) {
      await writeFile(training, JSON.stringify(invalid))
      expect(collector.snapshot().training).toBeUndefined()
    }
    await writeFile(training, 'x'.repeat(65_537))
    expect(collector.snapshot().training).toBeUndefined()
    const valid = {
      ...base, runId: 'c'.repeat(32), configId: 'd'.repeat(64), model: 'Qwen-70B',
      backend: 'fsdp', loss: -1, baselineLoss: 2, evalLoss: 1.25, peakVramMiB: 1024,
      contractCases: 8, baselineContractPass: 4, candidateContractPass: 7,
      curve: [null, { step: -1, loss: 2 }, { step: 4, loss: 1.25 }],
    }
    await writeFile(training, JSON.stringify(valid))
    await writeFile(history, JSON.stringify([null, base, valid]))
    const snapshot = collector.snapshot()
    expect(snapshot.training).toMatchObject({
      backend: 'fsdp', baselineLoss: 2, evalLoss: 1.25, peakVramMiB: 1024,
      baselineContractPass: 4, candidateContractPass: 7, curve: [{ step: 4, loss: 1.25 }],
    })
    expect(snapshot.training?.loss).toBeUndefined()
    expect(snapshot.trainingHistory).toHaveLength(1)
    await writeFile(history, 'x'.repeat(1_048_577))
    expect(collector.snapshot().trainingHistory).toBeUndefined()
  })

  it('restores the persisted OFF switch and does not interfere with a new Host session', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phoenix-telemetry-'))
    roots.push(folder)
    const filename = join(folder, 'usage.json')
    const collector = new TokenTelemetryCollector(filename)
    instances.push(collector)
    await collector.setEnabled(false)
    await collector.dispose()
    instances.pop()

    const restarted = new TokenTelemetryCollector(filename)
    instances.push(restarted)
    expect(restarted.snapshot().enabled).toBe(false)
    expect(restarted.snapshot().records).toHaveLength(0)
  })
})
