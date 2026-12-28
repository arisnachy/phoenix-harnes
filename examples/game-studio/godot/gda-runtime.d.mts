export function resolveGameProject(workspace: string, project: string): string
export function buildGdaOperation(op: string, params?: { scene?: string; action?: string; frames?: number }): string[]
export function assertGdaResult<T>(op: string, result: T): T
