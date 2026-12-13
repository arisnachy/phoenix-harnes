import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { DEFAULT_LOCAL_MODEL_ID } from './catalog.js'
import { isLocalContextPreference } from './context-preference.js'
import { isContextCalibration } from './context-calibration.js'
import type { LocalModelMode, LocalModelPersistentState } from './types.js'

/** Filesystem I/O required by the durable Phoenix Local state store. */
export interface LocalModelStateIo {
  statePath: string
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, data: string, encoding: 'utf8'): Promise<unknown>
  rename(from: string, to: string): Promise<unknown>
  mkdir(path: string, options: { recursive: true }): Promise<unknown>
}

/** Durable load/save contract for Phoenix Local runtime preferences. */
export interface LocalModelStateStore {
  load(): Promise<LocalModelPersistentState>
  save(state: LocalModelPersistentState): Promise<void>
}

const LEGACY_DEFAULT_LOCAL_MODEL_ID = 'qwen3.5-4b-q4-k-m'
const PREVIOUS_DEFAULT_LOCAL_MODEL_ID = 'gemma-4-e2b-it-q4-0'
const STATE_SCHEMA_VERSION = 2

const DEFAULT_STATE: Readonly<LocalModelPersistentState> = Object.freeze({
  mode: 'on-demand',
  selectedModelId: DEFAULT_LOCAL_MODEL_ID,
  installedModelIds: [],
  thinking: false,
})

function isMode(value: unknown): value is LocalModelMode {
  return value === 'off' || value === 'on-demand' || value === 'always-on'
}

function normalizeState(value: unknown, migrateLegacyDefault = false): LocalModelPersistentState {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_STATE, installedModelIds: [] }
  const record = value as Record<string, unknown>
  const mode = isMode(record['mode']) ? record['mode'] : DEFAULT_STATE.mode
  const selectedModelIdRaw = typeof record['selectedModelId'] === 'string' && record['selectedModelId'].length > 0
    ? record['selectedModelId']
    : DEFAULT_STATE.selectedModelId
  const installedModelIds = Array.isArray(record['installedModelIds'])
    ? [...new Set(record['installedModelIds'].filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))]
    : []
  // Switch only unused previous defaults to the lighter Ollama Qwen.
  // Never override an installed Gemma or an explicitly selected Qwen 4B.
  const unusedLegacyQwen = record['schema'] !== STATE_SCHEMA_VERSION
    && selectedModelIdRaw === LEGACY_DEFAULT_LOCAL_MODEL_ID
  const unusedGemmaDefault = selectedModelIdRaw === PREVIOUS_DEFAULT_LOCAL_MODEL_ID
  const selectedModelId = migrateLegacyDefault
    && installedModelIds.length === 0
    && (unusedLegacyQwen || unusedGemmaDefault)
    ? DEFAULT_STATE.selectedModelId
    : selectedModelIdRaw
  const rawThinking = record['thinking']
  const thinking = rawThinking === null || typeof rawThinking === 'boolean'
    || (typeof rawThinking === 'string' && rawThinking.length > 0 && rawThinking.length <= 64)
    ? rawThinking : (DEFAULT_STATE.thinking ?? false)
  const rawPreferences = record['thinkingPreferences']
  const thinkingPreferences = typeof rawPreferences === 'object' && rawPreferences !== null && !Array.isArray(rawPreferences)
    ? Object.fromEntries(Object.entries(rawPreferences).filter(([id, value]) => id.length > 0 && id.length <= 512
      && (value === null || typeof value === 'boolean' || (typeof value === 'string' && value.length > 0 && value.length <= 64)))
      .slice(-128)) : {}
  const rawContexts = record['contextPreferences']
  const contextPreferences = typeof rawContexts === 'object' && rawContexts !== null && !Array.isArray(rawContexts)
    ? Object.fromEntries(Object.entries(rawContexts)
      .filter(([id, preference]) => id.length > 0 && id.length <= 512 && isLocalContextPreference(preference)))
    : {}
  const rawCalibrations = record['contextCalibrations']
  const contextCalibrations = typeof rawCalibrations === 'object' && rawCalibrations !== null && !Array.isArray(rawCalibrations)
    ? Object.fromEntries(Object.entries(rawCalibrations)
      .filter(([id, profile]) => id.length > 0 && id.length <= 512 && isContextCalibration(profile)).slice(0, 128)) : {}
  return { mode, selectedModelId, installedModelIds, thinking,
    ...(Object.keys(thinkingPreferences).length === 0 ? {} : { thinkingPreferences }),
    ...(Object.keys(contextPreferences).length === 0 ? {} : { contextPreferences }),
    ...(Object.keys(contextCalibrations).length === 0 ? {} : { contextCalibrations }) }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT'
}

/**
 * Create an atomic JSON-backed Phoenix Local state store.
 * @param io - Filesystem operations and state path owned by the caller.
 * @returns A state store that normalizes reads and writes state atomically.
 */
export function createLocalModelStateStore(io: LocalModelStateIo): LocalModelStateStore {
  return {
    async load(): Promise<LocalModelPersistentState> {
      try {
        const raw = await io.readFile(io.statePath, 'utf8')
        return normalizeState(JSON.parse(raw) as unknown, true)
      } catch (error) {
        if (isMissingFile(error)) return { ...DEFAULT_STATE, installedModelIds: [] }
        throw error
      }
    },

    async save(state: LocalModelPersistentState): Promise<void> {
      const normalized = normalizeState(state)
      const directory = path.dirname(io.statePath)
      const temporaryPath = `${io.statePath}.tmp-${randomUUID()}`
      await io.mkdir(directory, { recursive: true })
      await io.writeFile(temporaryPath, `${JSON.stringify({ schema: STATE_SCHEMA_VERSION, ...normalized }, null, 2)}\n`, 'utf8')
      await io.rename(temporaryPath, io.statePath)
    },
  }
}
