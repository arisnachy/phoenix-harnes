/** Serialized private atomic JSON persistence for local mailbox state. */
import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'

/** File persistence with one owner per plugin instance. */
export class MailFile<T> {
  private tail: Promise<unknown> = Promise.resolve()
  constructor(private readonly path: string, private readonly empty: () => T, private readonly parse: (value: unknown) => T,
    private readonly maxBytes?: number) {}
  /** Read the latest committed state.
   * @returns Validated state.
   */
  async read(): Promise<T> { await this.tail; return this.load() }
  private async load(): Promise<T> {
    let source: string
    try { source = this.maxBytes === undefined ? await readFile(this.path, 'utf8') : await this.boundedRead(this.maxBytes) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.empty()
      throw error
    }
    return this.parse(JSON.parse(source))
  }
  private async boundedRead(maxBytes: number): Promise<string> {
    const file = await open(this.path,'r')
    try {
      const stat=await file.stat()
      if (!stat.isFile() || stat.size > maxBytes || !Number.isSafeInteger(stat.size)) throw Error('private mail file exceeds bounded storage budget')
      const bytes=Buffer.alloc(stat.size)
      let offset=0
      while(offset<bytes.length){
        const read=await file.read(bytes,offset,bytes.length-offset,offset)
        if (read.bytesRead===0) throw Error('private mail file changed during read')
        offset+=read.bytesRead
      }
      if ((await file.stat()).size!==stat.size) throw Error('private mail file changed during read')
      return bytes.toString('utf8')
    } finally { await file.close() }
  }
  /** Serialize and atomically commit a mutation.
   * @param update Transformation of current durable state.
   * @param syncWrite - flush the temporary file before atomic rename (reservation durability, no directory fsync guarantee).
   * @returns Newly committed state.
   */
  change(update: (state: T) => T, syncWrite = false): Promise<T> {
    const next = this.tail.then(async () => {
      const state = this.parse(update(await this.load()))
      const serialized=`${JSON.stringify(state)}\n`
      if (this.maxBytes !== undefined && Buffer.byteLength(serialized,'utf8')>this.maxBytes) throw Error('private mail file exceeds bounded storage budget')
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${randomUUID()}.tmp`
      if (syncWrite) {
        const handle = await open(temporary,'wx',0o600)
        try { await handle.writeFile(serialized); await handle.sync() } finally { await handle.close() }
      } else await writeFile(temporary, serialized, { mode: 0o600 })
      await rename(temporary, this.path)
      return state
    })
    this.tail = next.catch(() => { /* Mutation caller observes failure; later mutations can retry. */ })
    return next
  }
}

/** Narrow objects at wire and durable-file boundaries.
 * @param value Untrusted value.
 * @returns Object properties, or throws for non-record input.
 */
export function mailRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid mail data')
  return value as Record<string, unknown>
}
/** Read a bounded string at the mail wire boundary.
 * @param value Untrusted property.
 * @param limit Maximum character length.
 * @returns Validated nonempty string.
 */
export function mailString(value: unknown, limit = 1024): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > limit) throw new Error('invalid mail string')
  return value
}
/** Canonicalize a single email address without trusting display names or recipient lists.
 * @param value Address or one provider display-name address.
 * @returns Canonical address.
 */
export function mailAddress(value: string): string {
  const address = (value.match(/^[^<>]*<([^<>]+)>$/u)?.[1] ?? value).trim().toLowerCase()
  if (address.length > 320 || !/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/u.test(address)) throw new Error('invalid email address')
  return address
}
