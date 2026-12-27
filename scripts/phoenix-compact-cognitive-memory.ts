/**
 * Offline compaction of an immutable, independently backed-up cognitive
 * index. Session archives and the live Host are never changed by this CLI.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { compactCognitiveLedger, CognitiveMemoryLedger } from '../packages/session/session-learning/src/cognitive.ts'

const [flag, source, destination, ...rest] = process.argv.slice(2)
if (flag !== '--frozen-backup' || source === undefined || destination === undefined || rest.length !== 0) {
  console.error('Usage: node --import tsx scripts/phoenix-compact-cognitive-memory.ts --frozen-backup <source-backup.jsonl> <new-destination.jsonl>')
  process.exitCode = 2
} else {
  try {
    const receipt = await compactCognitiveLedger(source, destination)
    const ledger = new CognitiveMemoryLedger(destination)
    await ledger.load()
    const verifyHash = createHash('sha256')
    for await (const bytes of createReadStream(destination)) verifyHash.update(bytes)
    if (verifyHash.digest('hex') !== receipt.destinationSha256) throw new Error('cognitive destination hash verification failed')
    console.log(JSON.stringify({ status: 'verified', ...receipt, restoredRecords: ledger.allRecords().length }))
  } catch (error) {
    // No raw records or paths are emitted. An incomplete destination must
    // never be activated; it is preserved for explicit administrator review.
    const safeReasons = [
      'is not valid JSON', 'exceeds size limit', 'has no operation', 'has no record',
      'has invalid record identity', 'has invalid provenance', 'has invalid source key', 'has unsupported operation',
    ]
    const rowError = error instanceof Error ? /^cognitive memory row(?: [0-9]+)? (.+)$/.exec(error.message) : null
    const reason = error instanceof Error && rowError !== null && safeReasons.includes(rowError[1] ?? '')
      ? error.message
      : 'see administrator diagnostics'
    console.error('Reason: ' + reason)
    console.error('Offline compaction failed; no activation receipt has been issued. Keep the original backup.')
    process.exitCode = 1
  }
}
