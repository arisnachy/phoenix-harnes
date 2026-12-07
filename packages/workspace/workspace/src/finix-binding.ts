import { randomUUID } from 'node:crypto'
import { SessionId } from '@phoenix-ai/dsh-session'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@phoenix-ai/dsh-storage-domain'
import { z } from 'zod'
import type { WorkspaceId } from './types.ts'

const binding = z.strictObject({
  sessionId: z.string().regex(/^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u).transform(SessionId),
})
const spec = defineDomain({
  name: 'finix_space_bindings',
  version: 1,
  tables: { bindings: domainTable<WorkspaceId, z.infer<typeof binding>>(binding) },
})

/**
 * Private Host reservations for a dedicated Finix session, independent of Kira's
 * selected session. A reservation is not a live agent or permission to use it.
 * The provisioning caller must supply the authorized workspace and verify the
 * exact restored session before exposing any operation.
 */
export class FinixBindingRegistry {
  private readonly pending = new Map<WorkspaceId, Promise<SessionId>>()
  private readonly table

  private constructor(private readonly domain: Domain<typeof spec>) {
    this.table = domain.table('bindings')
  }

  /**
   * Open the single Host-owned registry for this storage facility.
   * @param facility - The Host's storage domain facility.
   * @returns An owned registry that the caller must close during teardown.
   */
  static async open(facility: DomainFacility): Promise<FinixBindingRegistry> {
    return new FinixBindingRegistry(await facility.open(spec))
  }

  /**
   * Read the last durable reservation (not any in-flight write).
   * @param workspace - The already-authorized workspace identity.
   * @returns The reserved dedicated session ID, if present.
   */
  get(workspace: WorkspaceId): SessionId | undefined {
    return this.table.get(workspace)?.sessionId
  }

  /**
   * Check whether an exact ID is reserved, independently of which workspace is selected.
   * @param session - The exact candidate session.
   * @returns Whether a durable reservation claims this session ID.
   */
  isReserved(session: SessionId): boolean {
    for (const [, row] of this.table.entries()) {
      if (row.sessionId === session) return true
    }
    return false
  }

  /**
   * Reserve once before provisioning, so restart after an interrupted open
   * can continue under the same Host-generated ID. Never accepts a caller ID.
   * @param workspace - The already-authorized workspace identity.
   * @returns The exact ID, only after its reservation is durable.
   */
  reserve(workspace: WorkspaceId): Promise<SessionId> {
    const existing = this.get(workspace)
    if (existing !== undefined) return Promise.resolve(existing)
    const pending = this.pending.get(workspace)
    if (pending !== undefined) return pending

    const sessionId = SessionId('session-' + randomUUID())
    const operation = this.table.put(workspace, { sessionId }).then(() => sessionId)
      .finally(() => { this.pending.delete(workspace) })
    this.pending.set(workspace, operation)
    return operation
  }

  /**
   * Drain and close the owned registry.
   * @returns Resolution when the backend has been released.
   */
  close(): Promise<void> {
    return this.domain.close()
  }
}
