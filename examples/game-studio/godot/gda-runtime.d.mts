export function resolveGameProject(workspace: string, project: string): string
export function buildGdaOperation(op: string, params?: { scene?: string; action?: string; key?: string; route?: "state" | "event"; frames?: number }): string[]
export function assertGdaResult<T>(op: string, result: T): T

export function archiveGameCheckpoint(project: string, label: string, state: {
  schemaVersion: number;engine: string;status: string;capturedAt: number;width: number;height: number;
  bytes: number;sha256: string;sessionId: string;renderFrame: number;scene: string;frame: string
}): { label: string;frame: string;receipt: string;sha256: string;renderFrame: number;scene: string }

export function prepareNativeQaFrameBudget(project: string): { mode: string; maxFps: number | null; release(): void }
