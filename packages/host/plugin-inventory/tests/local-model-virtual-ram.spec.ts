import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { openVirtualCheckpoint } from '../src/local-model/virtual-checkpoint.ts'
import { executeVirtualContext } from '../src/local-model/virtual-context.ts'
import { VirtualMemoryGovernor } from '../src/local-model/virtual-memory-governor.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, open: vi.fn(real.open) }
})

const corruptionKey = 'd'.repeat(64)
const corruptionIdentity = 'journal corruption fixture'

async function withJournalDirectory(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-virtual-invalid-'))
  try { await run(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

function editJournal(root: string, edit: (db: DatabaseSync) => void): void {
  const filename = createHash('sha256').update(corruptionKey).digest('hex') + '.sqlite'
  const db = new DatabaseSync(join(root, filename))
  try { edit(db) }
  finally { db.close() }
}

describe('virtual RAM checkpoint journal', () => {
  it('waits for a recovery margin before readmitting the model', async () => {
    let available = 4
    const governor = new VirtualMemoryGovernor({
      freeBytes: () => available, reserveBytes: 5, recoveryHeadroomBytes: 3, sampleMs: 1, maxRecoveries: 1,
      release: () => { available = 6; setTimeout(() => { available = 9 }, 15) },
      readmit: async () => { expect(available).toBe(9) },
    })
    await expect(governor.run(AbortSignal.timeout(1_000), async () => 'ok')).resolves.toBe('ok')
  })
  it('reopens a durable checkpoint and continues without repeating a committed range', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-virtual-ram-'))
    const key = 'a'.repeat(64)
    const identity = 'exact input and runtime configuration'
    const document = 'abcdefghij'
    const read: string[] = []
    const stop = new AbortController()
    const run = async (interrupt: boolean) => {
      using journal = await openVirtualCheckpoint(root, key, identity)
      const source = journal.storeSource(document)
      return await executeVirtualContext(source, {
        pageBudget: 4, evidenceBudget: 100,
        countPageTokens: text => text.length, countEvidenceTokens: text => text.length,
        readPage: async (_page, text) => { read.push(text); return 'private evidence ' + text },
        reduceEvidence: async text => text,
        retainReceipts: false,
        resume: journal.resume(),
        onPage: (receipt, state) => {
          journal.commit(receipt, state)
          if (interrupt) stop.abort(new Error('simulated Host shutdown'))
        },
        ...(interrupt ? { signal: stop.signal } : {}),
      })
    }
    try {
      await expect(run(true)).rejects.toThrow('simulated Host shutdown')
      expect(read).toEqual(['abcd'])
      const resumed = await run(false)
      expect(read).toEqual(['abcd', 'efgh', 'ij'])
      expect(resumed).toEqual({ coveredCodeUnits: 10, receipts: [],
        evidence: 'private evidence abcd\n\nprivate evidence efgh\n\nprivate evidence ij' })
      using journal = await openVirtualCheckpoint(root, key, identity)
      expect(journal.ranges()).toEqual([{ start: 0, end: 4 }, { start: 4, end: 8 }, { start: 8, end: 10 }])
      await expect(openVirtualCheckpoint(root, key, 'another model or source')).rejects.toThrow('checkpoint identity')
      for (const name of await readdir(root)) {
        expect((await readFile(join(root, name))).includes('private evidence')).toBe(false)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('releases only the local lease on pressure and repeats only the interrupted inference', async () => {
    let available = 10
    const events: string[] = []
    const governor = new VirtualMemoryGovernor({
      freeBytes: () => available, reserveBytes: 5, sampleMs: 1, maxRecoveries: 2,
      release: () => { events.push('release') },
      readmit: async () => { events.push('readmit') },
    })
    const signal = AbortSignal.timeout(1_000)
    const result = await governor.run(signal, async (attempt) => {
      events.push('infer')
      if (events.length === 1) {
        available = 4
        await new Promise<void>((resolve) => {
          attempt.addEventListener('abort', () => { available = 10; resolve() }, { once: true })
        })
        attempt.throwIfAborted()
      }
      return 'ok'
    })
    expect(result).toBe('ok')
    expect(events).toEqual(['infer', 'release', 'readmit', 'infer'])
    expect(governor.recoveries).toBe(1)
  })

  it('rejects duplicated commits and a modified encrypted page', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-virtual-state-'))
    const key = 'b'.repeat(64)
    try {
      {
        using journal = await openVirtualCheckpoint(root, key, 'first version')
        const receipt = { start: 0, end: 4, tokens: 4, evidence: 'test evidence' }
        const state = { coveredCodeUnits: 4, evidence: receipt.evidence }
        journal.commit(receipt, state)
        expect(() => { journal.commit(receipt, state) }).toThrow('already advanced')
        expect(journal.ranges()).toEqual([{ start: 0, end: 4 }])
      }
      const database = (await readdir(root)).find(name => name.endsWith('.sqlite'))
      if (database === undefined) throw new Error('Missing checkpoint database')
      const raw = new DatabaseSync(join(root, database))
      try { raw.exec('UPDATE page SET evidence = zeroblob(length(evidence))') }
      finally { raw.close() }
      using journal = await openVirtualCheckpoint(root, key, 'first version')
      expect(() => { journal.verifyCoverage() }).toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('streams an encrypted source larger than a chunk without splitting Unicode', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-virtual-source-'))
    const text = 'x'.repeat(65_535) + '🌐\nLAST'
    const key = 'c'.repeat(64)
    try {
      using journal = await openVirtualCheckpoint(root, key, 'unicode source')
      const source = journal.storeSource(text)
      expect([...source.chunks(0)]).toEqual([{ start: 0, text: text.slice(0, 65_535) }, { start: 65_535, text: '🌐\nLAST' }])
      expect([...source.chunks(65_537)]).toEqual([{ start: 65_535, text: '🌐\nLAST' }])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses an invalid capability and preserves a file creation failure', async () => {
    await withJournalDirectory(async (root) => {
      await expect(openVirtualCheckpoint(root, 'short-key', corruptionIdentity)).rejects.toThrow('Invalid virtual checkpoint key')
      const denied = Object.assign(new Error('checkpoint file access denied'), { code: 'EACCES' })
      vi.mocked(open).mockRejectedValueOnce(denied)
      await expect(openVirtualCheckpoint(root, corruptionKey, corruptionIdentity)).rejects.toBe(denied)
    })
  })

  it('rejects absent, resized, and incomplete checkpoint sources', async () => {
    await withJournalDirectory(async (root) => {
      using journal = await openVirtualCheckpoint(root, corruptionKey, corruptionIdentity)
      expect(() => journal.loadSource()).toThrow('Missing virtual checkpoint source')
      journal.storeSource('abc')
      expect(() => journal.storeSource('abcdef')).toThrow('source length changed')
      expect([...journal.loadSource().chunks(0)]).toEqual([{ start: 0, text: 'abc' }])
      editJournal(root, (db) => { db.exec('DELETE FROM source') })
      expect(() => journal.loadSource()).toThrow('Incomplete virtual checkpoint source')
    })
  })

  it('rejects a gap before the final authenticated source chunk', async () => {
    await withJournalDirectory(async (root) => {
      using journal = await openVirtualCheckpoint(root, corruptionKey, corruptionIdentity)
      journal.storeSource('x'.repeat(65_536) + 'end')
      editJournal(root, (db) => { db.exec('DELETE FROM source WHERE start = 0') })
      expect(() => [...journal.loadSource().chunks(0)]).toThrow('Incomplete virtual source chunks')
    })
  })

  it('checks the length of a decrypted source chunk against its range', async () => {
    await withJournalDirectory(async (root) => {
      using journal = await openVirtualCheckpoint(root, corruptionKey, corruptionIdentity)
      journal.storeSource('abc')
      const key = Buffer.from(corruptionKey, 'hex')
      const identity = createHmac('sha256', key).update(corruptionIdentity).digest('hex')
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(identity + ':source:0:3'))
      const encrypted = Buffer.concat([cipher.update('ab', 'utf8'), cipher.final()])
      const payload = Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
      editJournal(root, (db) => { db.prepare('UPDATE source SET payload = ?').run(payload) })
      expect(() => [...journal.loadSource().chunks(0)]).toThrow('Invalid virtual source chunk length')
    })
  })

  it('detects invalid page ranges, missing pages, and a missing aggregate checkpoint', async () => {
    await withJournalDirectory(async (root) => {
      using journal = await openVirtualCheckpoint(root, corruptionKey, corruptionIdentity)
      expect(journal.ranges()).toEqual([])
      const receipt = { start: 0, end: 3, tokens: 3, evidence: 'abc' }
      const state = { coveredCodeUnits: 3, evidence: receipt.evidence }
      expect(() => { journal.commit(receipt, { ...state, coveredCodeUnits: 2 }) }).toThrow('Invalid virtual page range')
      journal.commit(receipt, state)
      editJournal(root, (db) => { db.exec('UPDATE page SET start = 1') })
      expect(() => { journal.verifyCoverage() }).toThrow('Invalid virtual checkpoint coverage')
      editJournal(root, (db) => { db.exec('DELETE FROM page') })
      expect(() => { journal.verifyCoverage() }).toThrow('Incomplete virtual checkpoint coverage')
      editJournal(root, (db) => { db.exec('UPDATE checkpoint SET payload = NULL') })
      expect(() => journal.resume()).toThrow('Incomplete virtual checkpoint')
    })
  })

  it('waits for RAM to recover and discards a result completed after interruption', async () => {
    const readouts = [10, 10, 1, 1, 10, 10]
    const events: string[] = []
    const governor = new VirtualMemoryGovernor({
      freeBytes: () => readouts.shift() ?? 10, reserveBytes: 5, sampleMs: 1, maxRecoveries: 1,
      release: () => { events.push('release') },
      readmit: async () => { events.push('readmit'); expect(readouts).toEqual([10]) },
    })
    const result = await governor.run(AbortSignal.timeout(1_000), async (attempt) => {
      if (events.length !== 0) return 'fresh result'
      events.push('first inference')
      await new Promise<void>((resolve) => { attempt.addEventListener('abort', () => { resolve() }, { once: true }) })
      return 'interrupted result'
    })
    expect(result).toBe('fresh result')
    expect(events).toEqual(['first inference', 'release', 'readmit'])
    expect(governor.recoveries).toBe(1)
  })

  it('stops at the recovery limit without launching work below reserve', async () => {
    const governor = new VirtualMemoryGovernor({
      freeBytes: () => 1, reserveBytes: 5, sampleMs: 1, maxRecoveries: 0,
      release: () => {}, readmit: async () => {},
    })
    const result = governor.run(AbortSignal.timeout(1000), async () => { throw new Error('Unexpected inference') })
    await expect(result).rejects.toMatchObject({ code: 'memory-pressure' })
  })
})
