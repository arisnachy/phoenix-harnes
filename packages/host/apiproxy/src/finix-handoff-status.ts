/** Read-only ledger projection for the local-owner Finix carrier. */
export interface FinixHandoffStatusRow {
  readonly originSessionId: string
  readonly id: string
  readonly title: string
  readonly status: 'scheduled' | 'running' | 'completed' | 'failed' | 'paused' | 'cancelled'
  readonly nextRunAt: string
  readonly resultAt?: string
}

/** The caller provides only canonical, already-authorized session IDs. */
export type FinixHandoffStatusProvider = (
  origins: ReadonlySet<string>, signal: AbortSignal,
) => Promise<readonly FinixHandoffStatusRow[]>

/** Maximum authorized handoff rows returned by a single private view. */
export const FINIX_HANDOFF_STATUS_LIMIT = 12

/** One bounded result revision tied to a canonical origin and completion timestamp. */
export interface FinixHandoffResultRow {
  readonly originSessionId: string
  readonly id: string
  readonly finishedAt: string
  readonly text: string
  readonly truncated: boolean
}

/** Read an exact result revision only for canonical authorized origins. */
export type FinixHandoffResultProvider = (
  origins: ReadonlySet<string>, taskId: string, finishedAt: string, signal: AbortSignal,
) => Promise<FinixHandoffResultRow | undefined>
