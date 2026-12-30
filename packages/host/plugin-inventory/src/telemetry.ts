/** Privacy-safe token telemetry visible inside Settings, never a provider call. */
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EventEmitter } from 'node:events'
import { writeFileAtomic } from '@phoenix-ai/dsh-atomic-write'
import { dshHomePath } from '@phoenix-ai/dsh-home-paths'
import type { TokenTelemetryRecord, TokenTelemetrySnapshot } from './types.ts'

const DEFAULT_PATH = dshHomePath('telemetry', 'token-usage.json')
const RECORD_LIMIT = 600
const TRAINING_PATH = dshHomePath('telemetry', 'local-training.json')
type LearningSample = NonNullable<TokenTelemetrySnapshot['learning']>[number]
type NativeSample = NonNullable<TokenTelemetrySnapshot['nativeRequests']>[number]
type TrainingSample = NonNullable<TokenTelemetrySnapshot['training']>
const FILE_BYTES_LIMIT = 2_000_000
const FLUSH_DELAY_MS = 2_000
const METRICS = [
  'systemChars', 'schemaChars', 'historyChars', 'humanChars', 'assistantChars',
  'toolResultChars', 'runtimeContextChars', 'otherHistoryChars',
  'messageCount', 'toolCount', 'approximateInputTokens',
] as const
const USAGE = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const
const PERFORMANCE = ['turn', 'step', 'contextWindow', 'residentContextWindow',
  'stepPreparationMs', 'reusedSchemaPrefixChars', 'reusedHistoryPrefixChars',
  'modelHistoryChars', 'modelRuntimeContextChars', 'historyMetadataChars', 'approximateModelInputTokens',
  'requestBuildMs', 'firstChunkMs', 'firstTextMs', 'streamMs', 'summaryFirstMs'] as const
const SUMMARY_COUNTS = ['summaryObservedChunks', 'summaryRequested', 'summaryEmitted', 'summaryRejected',
  'summaryCancelled', 'summaryUnavailable', 'summaryBlockedSamples', 'summaryPendingAtClose'] as const

function performanceFields(input: Record<string, unknown>): Record<string, number | string> {
  const fields: Record<string, number | string> = {}
  for (const key of PERFORMANCE) {
    const value = input[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) fields[key] = value
  }
  for (const key of SUMMARY_COUNTS) {
    const value = input[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) fields[key] = value
  }
  if (input.streamOutcome === 'completed' || input.streamOutcome === 'error' || input.streamOutcome === 'aborted') {
    fields.streamOutcome = input.streamOutcome
  }
  if (typeof input.failureCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(input.failureCode)) {
    fields.failureCode = input.failureCode
  }
  return fields
}

type InputPayload = TokenTelemetryRecord & { readonly id: string }

function asRecord(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : undefined
}
function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}
function name(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 100).replace(/[^\w.:/-]/gu, '') : ''
}
function parseInput(raw: unknown): InputPayload | undefined {
  const input = asRecord(raw)
  if (!input || typeof input.id !== 'string' || input.id.length > 100) return undefined
  if (typeof input.at !== 'number' || !Number.isSafeInteger(input.at) || input.at < 0) return undefined
  const metrics = Object.fromEntries(METRICS.map(key => [key, count(input[key])]))
  return {
    ...metrics,
    ...performanceFields(input),
    ...(typeof input.largestSystemSections === 'string' && input.largestSystemSections.length <= 640
      && /^(?:[A-Za-z0-9_.:/-]{1,64}=\d{1,10})(?:;[A-Za-z0-9_.:/-]{1,64}=\d{1,10}){0,7}$/u.test(input.largestSystemSections)
      ? { largestSystemSections: input.largestSystemSections } : {}),
    ...input.reusedSystemPrefixChars === undefined ? {}
      : { reusedSystemPrefixChars: count(input.reusedSystemPrefixChars) },
    id: input.id,
    at: input.at,
    provider: name(input.provider),
    model: name(input.model),
    reasoningEffort: name(input.reasoningEffort),
    ...input.inputTokens === undefined ? {} : { inputTokens: count(input.inputTokens) },
    ...input.outputTokens === undefined ? {} : { outputTokens: count(input.outputTokens) },
    ...input.cacheReadTokens === undefined ? {} : { cacheReadTokens: count(input.cacheReadTokens) },
    ...input.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: count(input.cacheWriteTokens) },
    ...input.reasoningTokens === undefined ? {} : { reasoningTokens: count(input.reasoningTokens) },
  } as InputPayload
}

function parseNative(raw: unknown): NativeSample | undefined {
  const input = asRecord(raw)
  if (!input || typeof input.at !== 'number' || !Number.isSafeInteger(input.at) || input.at < 0) return undefined
  const source = asRecord(input.metrics)
  if (!source) return undefined
  const metrics: Record<string, number> = {}
  for (const key of ['observedAtMs', 'inputTokens', 'outputTokens', 'cachedPromptTokens', 'loadMs', 'prefillMs',
    'decodeMs', 'totalMs', 'firstNativeEventMs', 'firstVisibleMs', 'nativeRequestMs', 'nativePasses', 'decodeTokensPerSecond']) {
    const value = source[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) metrics[key] = value
  }
  return { at: input.at, model: name(input.model), metrics }
}

function parseLearning(raw: unknown): LearningSample | undefined {
  const value = asRecord(raw)
  if (!value || typeof value.at !== 'number' || !Number.isSafeInteger(value.at) || value.at < 0
    || (value.action !== 'recorded' && value.action !== 'reinforced')
    || typeof value.procedural !== 'boolean') return undefined
  return { at: value.at, action: value.action, procedural: value.procedural }
}

function parseTraining(raw: unknown): TrainingSample | undefined {
  const value = asRecord(raw)
  if (!value || typeof value.at !== 'number' || !Number.isSafeInteger(value.at) || value.at < 0
    || (value.state !== 'running' && value.state !== 'completed' && value.state !== 'failed')
    || typeof value.step !== 'number' || !Number.isSafeInteger(value.step) || value.step < 0
    || typeof value.totalSteps !== 'number' || !Number.isSafeInteger(value.totalSteps)
    || value.totalSteps < value.step) return undefined
  const metrics = Object.fromEntries([
    'loss', 'baselineLoss', 'evalLoss', 'peakVramMiB', 'trainedTokens', 'trainedExamples',
    'evalExamples', 'trainableParameters', 'trainingSeconds', 'elapsedSeconds',
  ].flatMap((key) => {
    const metric = value[key]
    return typeof metric === 'number' && Number.isFinite(metric) && metric >= 0 ? [[key, metric]] : []
  }))
  const runId = typeof value.runId === 'string' && /^[a-f0-9]{32}$/u.test(value.runId) ? value.runId : undefined
  const configId = typeof value.configId === 'string' && /^[a-f0-9]{64}$/u.test(value.configId) ? value.configId : undefined
  const model = typeof value.model === 'string' && /^[A-Za-z0-9_.-]{1,100}$/u.test(value.model) ? value.model : undefined
  const backend = value.backend === 'qlora' || value.backend === 'airllm' || value.backend === 'fsdp' ? value.backend : undefined
  const cases = typeof value.contractCases === 'number' && Number.isSafeInteger(value.contractCases)
    && value.contractCases > 0 && value.contractCases <= 32 ? value.contractCases : undefined
  const contract = cases === undefined ? {} : {
    contractCases: cases,
    ...typeof value.baselineContractPass === 'number' && Number.isSafeInteger(value.baselineContractPass)
      && value.baselineContractPass >= 0 && value.baselineContractPass <= cases ? { baselineContractPass: value.baselineContractPass } : {},
    ...typeof value.candidateContractPass === 'number' && Number.isSafeInteger(value.candidateContractPass)
      && value.candidateContractPass >= 0 && value.candidateContractPass <= cases
      ? { candidateContractPass: value.candidateContractPass } : {},
  }
  const curve = Array.isArray(value.curve) ? value.curve.slice(-60).flatMap((rawPoint) => {
    const point = asRecord(rawPoint)
    return point && typeof point.step === 'number' && Number.isSafeInteger(point.step) && point.step >= 0
      && point.step <= Number(value.step) && typeof point.loss === 'number'
      && Number.isFinite(point.loss) && point.loss >= 0 ? [{ step: point.step, loss: point.loss }] : []
  }) : undefined
  return {
    at: value.at, state: value.state, step: value.step, totalSteps: value.totalSteps, ...metrics, ...contract,
    ...runId === undefined ? {} : { runId },
    ...configId === undefined ? {} : { configId },
    ...model === undefined ? {} : { model },
    ...backend === undefined ? {} : { backend },
    ...curve === undefined ? {} : { curve },
  }
}

function readTraining(path: string): TrainingSample | undefined {
  try {
    if (statSync(path).size > 65_536) return undefined
    return parseTraining(JSON.parse(readFileSync(path, 'utf8')) as unknown)
  } catch { return undefined }
}

function readTrainingHistory(path: string): TrainingSample[] {
  try {
    if (statSync(path).size > 1_048_576) return []
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return Array.isArray(raw) ? raw.slice(0, 32).map(parseTraining)
      .filter((item): item is TrainingSample => item !== undefined && item.runId !== undefined) : []
  } catch { return [] }
}

/** One bounded, Host-owned observer. Stores counters only, never prompts or credentials. */
export class TokenTelemetryCollector {
  private enabled = true
  private records: InputPayload[] = []
  private learning: LearningSample[] = []
  private nativeRequests: NativeSample[] = []
  private timer: NodeJS.Timeout | undefined
  private saving: Promise<void> = Promise.resolve()

  constructor(private readonly path = DEFAULT_PATH, private readonly trainingPath = TRAINING_PATH) {
    try {
      if (statSync(this.path).size <= FILE_BYTES_LIMIT) {
        const data = asRecord(JSON.parse(readFileSync(this.path, 'utf8')) as unknown)
        if (typeof data?.enabled === 'boolean') this.enabled = data.enabled
        if (Array.isArray(data?.nativeRequests)) {
          this.nativeRequests = data.nativeRequests.map(parseNative).filter((v): v is NativeSample => v !== undefined)
            .slice(-RECORD_LIMIT)
        }
        if (Array.isArray(data?.learning)) {
          this.learning = data.learning.map(parseLearning).filter((v): v is LearningSample => v !== undefined)
            .slice(-RECORD_LIMIT)
        }
        if (Array.isArray(data?.records)) {
          this.records = data.records.map(parseInput).filter((v): v is InputPayload => v !== undefined)
            .slice(-RECORD_LIMIT)
        }
      }
    } catch { /* Missing/invalid state is not allowed to block Host startup. */ }
    const telemetryEvents: EventEmitter = process
    telemetryEvents.on('phoenix:telemetry:input', this.receiveInput)
    telemetryEvents.on('phoenix:telemetry:usage', this.receiveUsage)
    telemetryEvents.on('phoenix:telemetry:learning', this.receiveLearning)
    telemetryEvents.on('phoenix:telemetry:native', this.receiveNative)
  }

  private readonly receiveInput = (raw: unknown): void => {
    if (!this.enabled) return
    const event = parseInput(raw)
    if (!event) return
    this.records.push(event)
    if (this.records.length > RECORD_LIMIT) this.records.splice(0, this.records.length - RECORD_LIMIT)
    this.schedule()
  }

  private readonly receiveUsage = (raw: unknown): void => {
    if (!this.enabled) return
    const usage = asRecord(raw)
    if (!usage || typeof usage.id !== 'string') return
    const event = this.records.findLast(record => record.id === usage.id)
    if (!event) return
    for (const field of USAGE) {
      if (usage[field] !== undefined) {
        (event as unknown as Record<string, unknown>)[field] = count(usage[field])
      }
    }
    Object.assign(event, performanceFields(usage))
    this.schedule()
  }

  private readonly receiveNative = (raw: unknown): void => {
    if (!this.enabled) return
    const sample = parseNative(raw)
    if (!sample) return
    this.nativeRequests.push(sample)
    if (this.nativeRequests.length > RECORD_LIMIT) this.nativeRequests.splice(0, this.nativeRequests.length - RECORD_LIMIT)
    this.schedule()
  }

  private readonly receiveLearning = (raw: unknown): void => {
    if (!this.enabled) return
    const sample = parseLearning(raw)
    if (!sample) return
    this.learning.push(sample)
    if (this.learning.length > RECORD_LIMIT) this.learning.splice(0, this.learning.length - RECORD_LIMIT)
    this.schedule()
  }

  private schedule(): void {
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush().catch(() => {
        // Disk failures must not crash a running model turn or create an unhandled rejection.
      })
    }, FLUSH_DELAY_MS)
    this.timer.unref()
  }

  private flush(): Promise<void> {
    const snapshot = JSON.stringify({
      version: 1, enabled: this.enabled, records: this.records, learning: this.learning, nativeRequests: this.nativeRequests,
    })
    this.saving = this.saving.catch(() => undefined).then(() =>
      writeFileAtomic(this.path, snapshot, { mode: 0o600, dirMode: 0o700 }))
    return this.saving
  }

  /**
   * Return only counters, model labels and dates; records are newest first.
   * @returns Current sanitized telemetry snapshot.
   */
  snapshot(): TokenTelemetrySnapshot {
    const training = this.enabled ? readTraining(this.trainingPath) : undefined
    const trainingHistory = this.enabled ? readTrainingHistory(join(dirname(this.trainingPath), 'local-training-history.json')) : []
    return {
      enabled: this.enabled,
      records: this.records.map(({ id: _id, ...record }) => record).reverse(),
      learning: [...this.learning].reverse(),
      nativeRequests: [...this.nativeRequests].reverse(),
      ...training === undefined ? {} : { training },
      ...trainingHistory.length === 0 ? {} : { trainingHistory },
    }
  }

  /**
   * Persist collection preference without touching LLM routing or credentials.
   * @param enabled - Whether new requests should be collected.
   * @returns Updated sanitized telemetry snapshot.
   */
  async setEnabled(enabled: boolean): Promise<TokenTelemetrySnapshot> {
    this.enabled = enabled
    await this.flush()
    return this.snapshot()
  }

  /**
   * Clear retained counters but never erase sessions or cognitive memories.
   * @returns Empty sanitized telemetry snapshot.
   */
  async clear(): Promise<TokenTelemetrySnapshot> {
    this.records = []
    this.learning = []
    this.nativeRequests = []
    await this.flush()
    return this.snapshot()
  }

  /** Dispose listeners and wait for the final write before the Host/plugin is released. */
  async dispose(): Promise<void> {
    const telemetryEvents: EventEmitter = process
    telemetryEvents.off('phoenix:telemetry:input', this.receiveInput)
    telemetryEvents.off('phoenix:telemetry:usage', this.receiveUsage)
    telemetryEvents.off('phoenix:telemetry:learning', this.receiveLearning)
    telemetryEvents.off('phoenix:telemetry:native', this.receiveNative)
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    await this.flush()
  }
}
