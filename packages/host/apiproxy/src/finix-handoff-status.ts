/** Read-only ledger projection for the local-owner Finix carrier. */
export interface FinixHandoffStatusRow {
  readonly originSessionId: string
  readonly id: string
  readonly title: string
  readonly status: 'scheduled' | 'running' | 'completed' | 'failed' | 'paused' | 'cancelled'
  readonly nextRunAt: string
}

/** The caller provides only canonical, already-authorized session IDs. */
export type FinixHandoffStatusProvider = (
  origins: ReadonlySet<string>, signal: AbortSignal,
) => Promise<readonly FinixHandoffStatusRow[]>

export const FINIX_HANDOFF_STATUS_LIMIT = 12
