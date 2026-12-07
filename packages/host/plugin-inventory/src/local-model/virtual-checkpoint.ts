import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { VirtualContextResume, VirtualContextSource, VirtualPageReceipt } from './virtual-context.ts'

/** Per-request inference totals associated with the committed checkpoint. */
export interface VirtualCheckpointUsage {
  calls: number
  inputTokens: number
  outputTokens: number
}

const emptyUsage = { calls: 0, inputTokens: 0, outputTokens: 0 }

/** A transactional journal for one source, question, and model configuration. */
export class VirtualCheckpoint implements Disposable {
  constructor(private readonly db: DatabaseSync, private readonly key: Buffer, private readonly identity: string) {}

  /** Persist the source in independently authenticated chunks and return a bounded reader.
   * @param text - The authenticated request source, decoded as well-formed UTF-16.
   * @returns Incremental source whose lifetime is bound to this journal.
   */
  storeSource(text: string): VirtualContextSource {
    const length = text.length
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const lastEnd = this.db.prepare('SELECT COALESCE(MAX(end), 0) AS end FROM source').get()?.['end']
      if (lastEnd === 0) {
        const insert = this.db.prepare('INSERT INTO source (start, end, payload) VALUES (?, ?, ?)')
        let start = 0
        while (start < length) {
          let end = Math.min(start + 65_536, length)
          const next = text.charCodeAt(end)
          if (next >= 0xdc00 && next <= 0xdfff) end -= 1
          insert.run(start, end, this.encrypt(text.slice(start, end), `source:${start}:${end}`))
          start = end
        }
        this.db.prepare('INSERT INTO source_manifest (id, payload) VALUES (1, ?)')
          .run(this.encrypt(String(length), 'source-manifest'))
      } else if (lastEnd !== length) {
        throw new Error('Virtual checkpoint source length changed')
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.loadSource()
  }

  /** Reopen the encrypted disk-backed source belonging to this journal.
   * @returns Source reader whose lifetime is bound to the journal.
   */
  loadSource(): VirtualContextSource {
    const manifest = this.db.prepare('SELECT payload FROM source_manifest WHERE id = 1').get()?.['payload']
    if (!(manifest instanceof Uint8Array)) throw new Error('Missing virtual checkpoint source')
    const length = Number(this.decrypt(manifest, 'source-manifest'))
    if (!Number.isSafeInteger(length) || length <= 0 || this.db.prepare('SELECT MAX(end) AS end FROM source').get()?.['end'] !== length) {
      throw new Error('Incomplete virtual checkpoint source')
    }
    return { length, chunks: (offset: number) => this.sourceChunks(offset, length) }
  }

  private *sourceChunks(offset: number, length: number): Iterable<{ start: number; text: string }> {
    const next = this.db.prepare('SELECT start, end, payload FROM source WHERE end > ? ORDER BY end LIMIT 1')
    while (offset < length) {
      const row = next.get(offset) as { start: number; end: number; payload: Uint8Array } | undefined
      if (row === undefined || row.start > offset || row.end > length) throw new Error('Incomplete virtual source chunks')
      const text = this.decrypt(row.payload, `source:${row.start}:${row.end}`)
      if (text.length !== row.end - row.start) throw new Error('Invalid virtual source chunk length')
      yield { start: row.start, text }
      offset = row.end
    }
  }

  /** Read the last committed offset and evidence.
   * @returns The checkpoint, or undefined before the first page commits.
   */
  resume(): (VirtualContextResume & { usage: VirtualCheckpointUsage }) | undefined {
    const row = this.db.prepare('SELECT offset, payload FROM checkpoint WHERE id = 1').get() as {
      offset: number
      payload: Uint8Array | null
    }
    if (row.offset === 0 && row.payload === null) return undefined
    if (row.payload === null) throw new Error('Incomplete virtual checkpoint')
    const contents = JSON.parse(this.decrypt(row.payload, `checkpoint:${row.offset}`)) as {
      evidence: string
      usage: VirtualCheckpointUsage
    }
    return { coveredCodeUnits: row.offset, ...contents }
  }

  /** Append a page and its validated aggregate in one transaction.
   * @param receipt - Newly validated page and evidence.
   * @param state - Bounded resume state for the end of that page.
   * @param usage - Aggregate backend tokens and calls through this checkpoint.
   */
  commit(receipt: VirtualPageReceipt, state: VirtualContextResume, usage: VirtualCheckpointUsage = emptyUsage): void {
    if (state.coveredCodeUnits !== receipt.end || receipt.end <= receipt.start) throw new Error('Invalid virtual page range')
    const aggregate = this.encrypt(JSON.stringify({ evidence: state.evidence, usage }), `checkpoint:${receipt.end}`)
    const page = this.encrypt(receipt.evidence, `page:${receipt.start}:${receipt.end}`)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const update = this.db.prepare('UPDATE checkpoint SET offset = ?, payload = ? WHERE id = 1 AND offset = ?')
        .run(receipt.end, aggregate, receipt.start)
      if (update.changes !== 1) throw new Error('Virtual checkpoint was already advanced')
      this.db.prepare('INSERT INTO page (start, end, evidence) VALUES (?, ?, ?)').run(receipt.start, receipt.end, page)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Authenticate the committed source coverage, reading one evidence item at a time.
   * @returns Contiguous half-open UTF-16 ranges through the latest checkpoint.
   */
  ranges(): Array<{ start: number; end: number }> {
    return [...this.verifiedRanges()]
  }

  /** Authenticate committed pages before any resumed inference. */
  verifyCoverage(): void {
    for (const range of this.verifiedRanges()) void range
  }

  private *verifiedRanges(): Iterable<{ start: number; end: number }> {
    let offset = 0
    for (const row of this.db.prepare('SELECT start, end, evidence FROM page ORDER BY start').iterate() as Iterable<{
      start: number
      end: number
      evidence: Uint8Array
    }>) {
      if (row.start !== offset || row.end <= row.start) throw new Error('Invalid virtual checkpoint coverage')
      this.decrypt(row.evidence, `page:${row.start}:${row.end}`)
      yield { start: row.start, end: row.end }
      offset = row.end
    }
    if (offset !== (this.resume()?.coveredCodeUnits ?? 0)) throw new Error('Incomplete virtual checkpoint coverage')
  }

  private encrypt(value: string, record: string): Buffer {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(Buffer.from(`${this.identity}:${record}`))
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
  }

  private decrypt(value: Uint8Array, record: string): string {
    const decipher = createDecipheriv('aes-256-gcm', this.key, value.subarray(0, 12))
    decipher.setAAD(Buffer.from(`${this.identity}:${record}`))
    decipher.setAuthTag(value.subarray(12, 28))
    return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8')
  }

  [Symbol.dispose](): void {
    this.db.close()
    this.key.fill(0)
  }
}

/** Reopen or initialize a private encrypted virtual-context journal.
 * @param root - Host-owned directory for local inference checkpoints.
 * @param secret - Client-held 256-bit hexadecimal capability used as the encryption key.
 * @param identity - Fingerprint of source, question, and model configuration.
 * @param existingOnly - Refuse to create a journal when restoring disk-backed source.
 * @returns A journal that must be disposed at the end of the request.
 */
export async function openVirtualCheckpoint(
  root: string, secret: string, identity: string, existingOnly = false,
): Promise<VirtualCheckpoint> {
  if (!/^[0-9a-f]{64}$/u.test(secret)) throw new Error('Invalid virtual checkpoint key')
  const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
  const key = Buffer.from(secret, 'hex')
  const fingerprint = createHmac('sha256', key).update(identity).digest('hex')
  const filename = join(root, digest(secret) + '.sqlite')
  if (existingOnly) {
    const file = await open(filename, 'r')
    await file.close()
  } else {
    await mkdir(root, { recursive: true, mode: 0o700 })
    try {
      const file = await open(filename, 'wx', 0o600)
      await file.close()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true })
  try {
    db.exec(`PRAGMA busy_timeout = 1500;
      CREATE TABLE IF NOT EXISTS checkpoint (
        id INTEGER PRIMARY KEY CHECK (id = 1), identity TEXT NOT NULL, offset INTEGER NOT NULL, payload BLOB) STRICT;
      CREATE TABLE IF NOT EXISTS page (start INTEGER PRIMARY KEY, end INTEGER NOT NULL, evidence BLOB NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS source_manifest (id INTEGER PRIMARY KEY CHECK (id = 1), payload BLOB NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS source (start INTEGER PRIMARY KEY, end INTEGER NOT NULL UNIQUE, payload BLOB NOT NULL) STRICT;`)
    db.prepare('INSERT OR IGNORE INTO checkpoint VALUES (1, ?, 0, NULL)').run(fingerprint)
    if (db.prepare('SELECT identity FROM checkpoint WHERE id = 1').get()?.['identity'] !== fingerprint) {
      throw new Error('Virtual checkpoint identity does not match the selected source and model configuration')
    }
    return new VirtualCheckpoint(db, key, fingerprint)
  } catch (error) {
    db.close()
    key.fill(0)
    throw error
  }
}
