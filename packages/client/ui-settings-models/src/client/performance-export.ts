import type { PhoenixUpdateSnapshot, TokenTelemetryRecord, TokenTelemetrySnapshot } from '@phoenix-ai/dsh-api-remotes/client'
import type { HardwareInventorySnapshot } from './hardware-types.ts'
import type { PhoenixLocalModelSnapshot } from './PhoenixLocalPanel.tsx'

type DiagnosticCell = string | number | boolean
type DiagnosticRow = Record<string, DiagnosticCell>

const RECORD_KEYS = [
  'at', 'provider', 'model', 'reasoningEffort', 'turn', 'step', 'contextWindow', 'residentContextWindow',
  'systemChars', 'schemaChars', 'historyChars', 'humanChars', 'assistantChars', 'toolResultChars',
  'runtimeContextChars', 'otherHistoryChars', 'messageCount', 'toolCount', 'approximateInputTokens',
  'modelHistoryChars', 'modelRuntimeContextChars', 'historyMetadataChars', 'approximateModelInputTokens', 'largestSystemSections',
  'reusedSystemPrefixChars', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'reasoningTokens', 'stepPreparationMs', 'reusedSchemaPrefixChars', 'reusedHistoryPrefixChars',
  'requestBuildMs', 'firstChunkMs', 'firstTextMs', 'streamMs', 'streamOutcome', 'failureCode',
] as const satisfies readonly (keyof TokenTelemetryRecord)[]

const NATIVE_KEYS = [
  'observedAtMs', 'inputTokens', 'outputTokens', 'cachedPromptTokens', 'loadMs', 'prefillMs',
  'decodeMs', 'totalMs', 'firstNativeEventMs', 'firstVisibleMs', 'nativeRequestMs',
  'nativePasses', 'decodeTokensPerSecond',
] as const

function pick(source: object, keys: readonly string[]): DiagnosticRow {
  const result: DiagnosticRow = {}
  const row = source as Record<string, unknown>
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string' || typeof value === 'boolean'
      || (typeof value === 'number' && Number.isFinite(value))) result[key] = value
  }
  return result
}

/** Export allow-listed local measurements, never the entire runtime or session snapshot. */
export function buildPerformanceReport(
  telemetry: TokenTelemetrySnapshot,
  hardware?: HardwareInventorySnapshot,
  runtime?: PhoenixLocalModelSnapshot,
  update?: PhoenixUpdateSnapshot,
) {
  const selected = runtime?.catalog.find(entry => entry.id === runtime.selectedModelId)
  const installedCommit = update?.current
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    collectionEnabled: telemetry.enabled,
    phoenixCommit: installedCommit !== undefined && /^[a-f0-9]{7,64}$/iu.test(installedCommit) ? installedCommit : undefined,
    hardware: hardware === undefined ? undefined : {
      ...pick(hardware, ['observedAt', 'platform', 'architecture', 'cpuModel', 'logicalCores', 'availableParallelism',
        'totalRamBytes', 'freeRamBytes', 'ollamaDevicePolicy', 'fixedDiskBytes', 'freeDiskBytes']),
      gpuNames: hardware.gpuNames,
      nvidiaGpus: hardware.nvidiaGpus?.map(gpu => pick(gpu, ['index', 'totalVramBytes', 'freeVramBytes'])),
    },
    runtime: runtime === undefined ? undefined : {
      ...pick(runtime, ['mode', 'phase', 'thinking', 'activeRequests', 'lastRequiredContext', 'calibratingContext']),
      selected: selected === undefined ? undefined : pick(selected, ['id', 'displayName', 'backend',
        'sizeBytes', 'estimatedRamBytes', 'contextWindow', 'nativeContextWindow', 'residentContextWindow',
        'residentBytes', 'residentVramBytes', 'quantization', 'parameterSize', 'maxTokens']),
      lastNativePass: runtime.lastNativePass === undefined ? undefined : pick(runtime.lastNativePass, NATIVE_KEYS),
      calibration: runtime.contextCalibration === undefined ? undefined : {
        ...pick(runtime.contextCalibration, ['nativeContext', 'maxAllocated', 'safeContext', 'checkedAt', 'stopReason']),
        samples: runtime.contextCalibration.samples.map(sample => pick(sample, ['context', 'bytes', 'vramBytes', 'freeRam'])),
      },
    },
    localRequests: telemetry.records.filter(record => record.provider === 'phoenix-local')
      .map(record => pick(record, RECORD_KEYS)),
    nativeRequests: (telemetry.nativeRequests ?? []).map(record => ({
      ...pick(record, ['at', 'model']), ...pick(record.metrics, NATIVE_KEYS),
    })),
    note: 'Agent requests and native Ollama observations are independent timelines. Agent inputTokens excludes cached input; native inputTokens includes it. Host common prefix lengths are not KV cache hits. Legacy historyChars includes Host provenance; modelHistoryChars excludes it. Model input estimates are not actual tokenizer counts. Missing counters are not zero.',
  }
}

export type PerformanceReport = ReturnType<typeof buildPerformanceReport>

function csvCell(value: DiagnosticCell | undefined): string {
  if (value === undefined) return ''
  let text = String(value)
  if (typeof value === 'string' && /^[\s]*[=+@-]/u.test(value)) text = "'" + text
  return '"' + text.replace(/"/gu, '""') + '"'
}

/** A shared column set, with explicit source labels rather than guessed correlations. */
export function performanceCsv(report: PerformanceReport): string {
  const columns = ['source', ...new Set<string>([...RECORD_KEYS, ...NATIVE_KEYS])]
  const rows: DiagnosticRow[] = [
    ...report.localRequests.map(record => ({ source: 'agent', ...record })),
    ...report.nativeRequests.map(record => ({ source: 'ollama-native', ...record })),
  ]
  return [columns.join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(','))].join('\r\n')
}

/** Browser-local download; does not send measurements to a provider. */
export function downloadPerformanceReport(report: PerformanceReport, format: 'json' | 'csv'): void {
  const body = format === 'json' ? JSON.stringify(report, null, 2) : performanceCsv(report)
  const blob = new Blob([body], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = 'phoenix-performance-' + report.exportedAt.slice(0, 10) + '.' + format
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}
