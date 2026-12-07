import { Context } from '@phoenix-ai/cordis'
import Storage from '@phoenix-ai/dsh-storage'
import { DomainFacility } from '@phoenix-ai/dsh-storage-domain'
import { expect, it } from 'vitest'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { FinixBindingRegistry } from '../src/finix-binding.ts'
import { WorkspaceId } from '../src/index.ts'

async function open(pool: MemoryMediaPool) {
  const ctx = new Context()
  const storage = await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  const bindings = await FinixBindingRegistry.open(facility)
  return { bindings, close: async () => { await bindings.close(); await storage.dispose() } }
}

it('reserves a single Finix identity per workspace and recovers it after a Host restart', async () => {
  const pool = new MemoryMediaPool()
  const a = WorkspaceId('workspace-a')
  const b = WorkspaceId('workspace-b')
  const first = await open(pool)
  let reserved: string
  try {
    expect(first.bindings.get(a)).toBeUndefined()
    const [one, two] = await Promise.all([first.bindings.reserve(a), first.bindings.reserve(a)])
    reserved = one
    expect(two).toBe(one)
    expect(first.bindings.get(a)).toBe(one)
    expect(first.bindings.get(b)).toBeUndefined()
    expect(await first.bindings.reserve(b)).not.toBe(one)
    expect(first.bindings.isReserved(one)).toBe(true)
  } finally {
    await first.close()
  }

  const restarted = await open(pool)
  try {
    expect(await restarted.bindings.reserve(a)).toBe(reserved)
    expect(restarted.bindings.get(b)).not.toBe(reserved)
  } finally {
    await restarted.close()
  }
})

it('does not expose a reservation if its shared write fails, and permits an explicit retry', async () => {
  const pool = new MemoryMediaPool()
  const workspace = WorkspaceId('workspace-retry')
  const host = await open(pool)
  try {
    pool.failNextWrites = 1
    const one = host.bindings.reserve(workspace)
    const two = host.bindings.reserve(workspace)
    expect(host.bindings.get(workspace)).toBeUndefined()
    const results = await Promise.allSettled([one, two])
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(host.bindings.get(workspace)).toBeUndefined()
    const confirmed = await host.bindings.reserve(workspace)
    expect(host.bindings.get(workspace)).toBe(confirmed)
  } finally {
    await host.close()
  }
})
