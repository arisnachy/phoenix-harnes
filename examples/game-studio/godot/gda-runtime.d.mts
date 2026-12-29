export function resolveGameProject(workspace: string, project: string): string
export function buildGdaOperation(op: string, params?: { scene?: string; action?: string; key?: string; route?: "state" | "event"; frames?: number }): string[]
export function assertGdaResult<T>(op: string, result: T): T

type NativeCaptureState = {
  schemaVersion: number;engine: string;status: string;capturedAt: number;width: number;height: number;
  bytes: number;sha256: string;sessionId: string;renderFrame: number;scene: string;frame: string
}
type NativeCheckpoint = { label: string;frame: string;receipt: string;sha256: string;renderFrame: number;scene: string }
export function archiveGameCheckpoint(project: string, label: string, state: NativeCaptureState): NativeCheckpoint

export function prepareNativeQaFrameBudget(project: string): { mode: string; maxFps: number | null; release(): void }

export function runNativeInputProbe(
  project: string,
  params: { label: string; action?: string; key?: string; route?: "state" | "event"; frames: number },
  captureFrame: () => Promise<NativeCaptureState>,
  dispatchInput: (args: string[]) => Promise<unknown>
): Promise<{ input: unknown; before: NativeCheckpoint; after: NativeCheckpoint; changed: boolean; playabilityCertified: false }>
