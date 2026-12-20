/** Supported Phoenix Local runtime lifecycle policies. */
export type LocalModelMode = 'off' | 'on-demand' | 'always-on'

/** Exact model-native thinking value; null delegates to the Ollama default. */
export type LocalThinking = boolean | string | null

/** A per-model request; native and hardware limits remain authoritative. */
export type LocalContextPreference = 'auto' | 'max' | number

/** Only values reported by Ollama /api/show should be offered as named levels. */
export interface LocalThinkingCapabilities {
  values: Array<boolean | string>
  default: LocalThinking
}

/** Observable lifecycle phases for Phoenix Local. */
export type LocalModelPhase =
  | 'not-installed'
  | 'installing'
  | 'ready'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'

/** Shared metadata of a local device model, regardless of inference backend. */
interface LocalModelMetadata {
  id: string
  displayName: string
  sizeBytes: number
  estimatedRamBytes: number
  /** Runtime-allocated request context, not the upstream model's maximum. */
  contextWindow: number
  /** Explicit allocation target, already bounded by the admitted context. */
  preferredContextWindow?: number
  /** Maximum candidate for request recovery, distinct from current live admission. */
  recoveryContextWindow?: number
  /** Smallest window passing the versioned local functional benchmark. */
  minimumWorkingContext?: number
  /** Verified resident CPU allocation for this artifact at the initial Ollama context; not peak startup memory. */
  verifiedBootstrapBytes?: number
  /** Successful synthetic catalog size and measured schema size; not real-tool certification. */
  localToolCapacity?: { maxTools: number; maxSchemaChars: number }
  /** Native architecture limit, if independently known. */
  nativeContextWindow?: number
  /** Internal conservative KV estimate from exact model geometry. */
  kvBytesPerToken?: number
  /** Measured resident allocation, not total or free hardware capacity. */
  residentBytes?: number
  residentVramBytes?: number
  residentContextWindow?: number
  capabilities?: string[]
  quantization?: string
  parameterSize?: string
  maxTokens: number
  recommended: boolean
}

/** Distinguish an already installed Ollama model from a managed GGUF artifact. */
export type LocalModelCatalogEntry = LocalModelMetadata & (
  | {
    backend: 'ollama'
    ollamaModel: string
  }
  | {
    backend: 'strata'
    strataId: string
    strataModelName: string
    profileHash?: string
    weightGroup?: string
    architecture?: string
    vision?: boolean
    lastRates?: { prefill?: number; decode?: number }
  }
  | {
    backend: 'rustingstrata'
    rustingStrataId: string
    rustingStrataModelName: string
    runtimeVersion?: string
    profileHash?: string
    weightGroup?: string
    architecture?: string
    vision?: boolean
    lastRates?: { prefill?: number; decode?: number }
  }
  | {
    backend: 'llama-server'
    modelFileName: string
    sourceUrl: string
    sha256: string
  }
)

/** Pinned native inference runtime artifact for one platform target. */
export interface LocalRuntimeManifest {
  version: string
  archiveName: string
  sourceUrl: string
  sha256: string
  archiveSizeBytes: number
  executableRelativePath: string
}

/** Synthetic selection/argument/abstention results; no real actions executed. */
export interface LocalToolCalibration {
  status: 'attempted' | 'completed' | 'unsupported'
  maxTools: number
  maxSchemaChars: number
  levels: { count: number; passed: number; total: number; promptTokens: number; schemaChars: number; elapsedMs: number }[]
  checkedAt: string
}

/** Measured allocation, not proof of full-window recall or model quality. */
export interface LocalContextCalibration {
  key: string
  nativeContext: number
  maxAllocated: number
  safeContext: number
  samples: { context: number; bytes: number; vramBytes: number; freeRam: number }[]
  stopReason: 'native' | 'memory' | 'unverified' | 'budget' | 'other-resident'
  checkedAt: string
  tools?: LocalToolCalibration
  /** Independent functional evidence, not a guarantee for every possible agent task. */
  workingProbe?: {
    status: 'passed' | 'failed' | 'deferred'
    context: number
    inputTokens: number
    outputTokens: number
    freeRam: number
    checkedAt: string
  }
}

/** Durable Phoenix Local preferences and installed-model inventory. */
export interface LocalModelPersistentState {
  mode: LocalModelMode
  selectedModelId: string
  installedModelIds: string[]
  rustingStrataExcludedIds?: string[]
  /** User choice; existing Qwen installations keep their previous off default. */
  thinking?: LocalThinking
  /** Persist explicit context choices by stable model id. */
  contextPreferences?: Record<string, LocalContextPreference>
  /** Exact model artifact and hardware profiles; no periodic full benchmark. */
  contextCalibrations?: Record<string, LocalContextCalibration>
}

/** Byte-level progress for a Phoenix Local artifact download. */
export interface LocalModelProgress {
  receivedBytes: number
  totalBytes?: number
}

/** Sanitized Phoenix Local runtime error exposed outside the Host. */
export interface LocalModelRuntimeError {
  code: string
  message: string
}

/** Host-owned receipt of the current or most recent installation. */
export interface LocalInstallReceipt {
  modelId: string
  stage: 'preparing' | 'runtime-download' | 'runtime-extract' | 'model-download' | 'verifying' | 'strata-setup' | 'activating' | 'complete' | 'failed'
}

/** Public runtime snapshot combining persistent state with transient process state. */
export interface LocalModelRuntimeSnapshot extends LocalModelPersistentState {
  activeRequests?: number
  /** Most recent context expansion requested by the selected agent/model. */
  lastRequiredContext?: number
  phase: LocalModelPhase
  contextCalibration?: Omit<LocalContextCalibration, 'key'>
  calibratingContext?: boolean
  /** Internal selected-model live admission after applying a matching profile. */
  calibratedContextWindow?: number
  installation?: LocalInstallReceipt
  progress?: LocalModelProgress
  pid?: number
  port?: number
  baseUrl?: string
  error?: LocalModelRuntimeError
  thinkingCapabilities?: LocalThinkingCapabilities
  /** Models physically present in Ollama, independent of PHOENIX linkage. */
  ollamaInstalledModelIds?: string[]
  strataInstalledModelIds?: string[]
  rustingStrataInstalledModelIds?: string[]
  rustingGatewayFirstAnswerMs?: number
  rustingStrataTelemetry?: import('./rustingstrata-runtime.js').RustingStrataTelemetry
  strataActive?: boolean
}
