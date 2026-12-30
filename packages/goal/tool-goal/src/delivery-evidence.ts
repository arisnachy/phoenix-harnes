import { createHash } from 'node:crypto'

type Row = Record<string, unknown>
const MAX_DELIVERIES = 4
const MAX_VERSIONS = 32

function record(value: unknown): Row | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : undefined
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9-]{1,128}$/iu.test(value)
}
function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function digest(value: string): string { return createHash('sha256').update(value).digest('hex') }
function sha(value: unknown): value is string { return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value) }
function json(value: unknown): Row | undefined {
  if (typeof value !== 'string' || value.length > 8_192) return undefined
  try { return record(JSON.parse(value)) } catch { return undefined }
}

interface Receipt {
  seq: number
  name: string
  body: Row
  artifact?: Row
}

/**
 * Read only native successful tool results from the current session after the matching goal revision.
 * The model receives hashes, cursors and booleans, never prose, plans, artifact contents or reasoning.
 */
export function goalDeliveryEvidence(events: readonly unknown[], objective: string): object | undefined {
  const current = record(events.findLast(value => record(value)?.type === 'goal/change'))
  const currentData = record(current?.data)
  const goal = record(currentData?.goal)
  if (currentData?.operation === 'clear' || goal?.objective !== objective || !identifier(goal.id)
    || !integer(goal.revision) || !integer(current?.seq)) return undefined
  const goalId = goal.id
  // The latest objective-changing event is the boundary; pause/resume only changes lifecycle revision.
  const first = events.findLast((value) => {
    const row = record(value)
    const data = record(row?.data)
    const ref = record(data?.goal)
    return row?.type === 'goal/change' && ref?.id === goalId && (data?.operation === 'create' || data?.operation === 'edit')
  })
  const firstRow = record(first)
  const firstSeq = firstRow?.seq
  const firstGoal = record(record(firstRow?.data)?.goal)
  if (!integer(firstSeq) || firstGoal?.objective !== objective || !integer(firstGoal.revision)) return undefined
  const calls = new Map<string, { name: string; seq: number }>()
  const receipts: Receipt[] = []
  const grouped = new Map<string, { seq: number; data: Row }[]>()
  for (const value of events) {
    const row = record(value)
    const data = record(row?.data)
    if (!data || !integer(row?.seq) || row.seq <= firstSeq) continue
    if (row.type === 'hardness/delivery' && data.goalId === goalId && identifier(data.id)) {
      const versions = grouped.get(data.id) ?? []
      versions.push({ seq: row.seq, data })
      grouped.set(data.id, versions)
    } else if (row.type === 'tool/call' && typeof data.callId === 'string'
      && typeof data.name === 'string' && ['ld_begin', 'ld_publish', 'ld_done'].includes(data.name)) {
      calls.set(data.callId, { name: data.name, seq: row.seq })
    } else if (row.type === 'tool/result' && data.error === undefined) {
      const message = record(data.message)
      const source = record(message?.source)
      const callId = source?.callId
      if (source?.kind !== 'tool' || typeof callId !== 'string') continue
      const call = calls.get(callId)
      const block = Array.isArray(message?.content) ? record(message.content[0]) : undefined
      if (!call || call.seq >= row.seq || block?.type !== 'tool-result' || block.toolCallId !== callId || block.isError !== false) continue
      const text = Array.isArray(block.content) ? record(block.content[0]) : undefined
      const body = text?.type === 'text' ? json(text.text) : undefined
      if (!body || body.goalId !== goalId || !identifier(body.id) || !integer(body.version)) continue
      const artifact = record(record(data.meta)?.artifact)
      receipts.push({ seq: row.seq, name: call.name, body, ...(artifact === undefined ? {} : { artifact }) })
    }
  }
  if (grouped.size === 0) return undefined
  const deliveries = [...grouped.entries()].slice(-MAX_DELIVERIES).map(([id, rows]) => {
    let contiguous = true, started = false, closed = false, version = 0, beginReceipt = false, closeReceipt = false
    const versions: { version: number; sha256: string; nativeArtifact: boolean; contentBytes: number }[] = []
    const matches = (name: string, seq: number, v: number, state: string) => receipts.filter(item => item.seq >= seq
      && item.name === name && item.body.id === id && item.body.version === v && item.body.state === state)
    for (const { seq, data } of rows) {
      if (!integer(data.version) || typeof data.closed !== 'boolean' || closed) { contiguous = false; continue }
      if (!started) {
        if (data.version !== 0 || data.closed || data.snapshot !== undefined) { contiguous = false; continue }
        started = true
        beginReceipt = matches('ld_begin', seq, 0, 'active').length > 0
        continue
      }
      if (data.closed) {
        if (data.version !== version || data.snapshot !== undefined) { contiguous = false; continue }
        closed = true
        closeReceipt = matches('ld_done', seq, version, 'closed').length > 0
        continue
      }
      if (data.version !== version+1) { contiguous = false; continue }
      version = data.version
      const snapshot = record(data.snapshot)
      const content = snapshot?.content
      const hash = snapshot?.sha256
      const visuals = snapshot?.visuals
      if (typeof content !== 'string' || content.length === 0 || content.length > 32000 || !sha(hash)
        || (visuals !== undefined && (!Array.isArray(visuals) || visuals.length === 0 || visuals.length > 6))) {
        contiguous = false
        continue
      }
      const encoded = visuals === undefined ? content : JSON.stringify({ document: content, visuals })
      if (encoded.length > 2_000_000 || digest(encoded) !== hash) { contiguous = false; continue }
      const nativeArtifact = matches('ld_publish', seq, version, 'active').some((item) => {
        if (item.body.sha256 !== hash || item.artifact?.id !== 'delivery-'+id+'-'+String(version)
          || item.artifact.executable !== false) return false
        if (visuals === undefined) return item.artifact.mime === 'text/plain' && item.artifact.data === content
        const presentation = record(item.artifact.data)
        return item.artifact.mime === 'application/vnd.phoenix.delivery+json'
          && presentation?.document === content && Array.isArray(presentation.visuals)
          && JSON.stringify({ document: presentation.document, visuals: presentation.visuals }) === encoded
      })
      versions.push({ version, sha256: hash, nativeArtifact, contentBytes: Buffer.byteLength(content, 'utf8') })
    }
    return { id, beginReceipt, contiguous: started && contiguous, closed, closeReceipt, versionCount: version,
      omittedVersions: Math.max(0, versions.length-MAX_VERSIONS), versions: versions.slice(-MAX_VERSIONS) }
  })
  return { goalId, revision: goal.revision, objectiveRevision: firstGoal.revision,
    omittedDeliveries: Math.max(0, grouped.size-MAX_DELIVERIES), deliveries }
}

/** Complete native lifecycle metadata can narrow redundant receipt discovery, never certify document content. */
export function hasCompleteNativeDeliveryEvidence(evidence: object | undefined): boolean {
  const source = record(evidence)
  if (!source || !identifier(source.goalId) || !integer(source.revision) || !integer(source.objectiveRevision)
      || source.objectiveRevision > source.revision || source.omittedDeliveries !== 0) return false
  const deliveries = source.deliveries
  if (!Array.isArray(deliveries) || deliveries.length === 0 || deliveries.length > MAX_DELIVERIES) return false
  return deliveries.every((item: unknown) => {
    const delivery = record(item)
    if (!delivery || !identifier(delivery.id) || delivery.beginReceipt !== true || delivery.contiguous !== true
      || delivery.closed !== true || delivery.closeReceipt !== true || delivery.omittedVersions !== 0
      || !integer(delivery.versionCount) || delivery.versionCount === 0 || delivery.versionCount > MAX_VERSIONS
      || !Array.isArray(delivery.versions) || delivery.versions.length !== delivery.versionCount) return false
    return delivery.versions.every((value: unknown, index: number) => {
      const version = record(value)
      return version?.version === index + 1 && version.nativeArtifact === true
        && sha(version.sha256) && integer(version.contentBytes) && version.contentBytes > 0
    })
  })
}
/** Render only verifier-owned facts; a native artifact receipt is not a screenshot or semantic pass. */
export function renderGoalDeliveryEvidence(evidence: object | undefined): string {
  if (evidence === undefined) return ''
  return `Host-recorded live delivery receipts (same goal/revision): ${JSON.stringify(evidence)}\n`
    + 'These are independently derived session-event and successful native-tool receipts, not Builder claims. '
    + 'A true nativeArtifact flag proves the exact presentation payload was accepted, not that every screen rendered it. '
    + 'Use hashes to compare the delivered data with the independently inspected artifact when applicable. '
    + 'Any false receipt, omitted range or gap must be assessed honestly against the original objective. '
    + 'Acceptance of this very completion judgement is its outcome, not a prerequisite: do not require a future circular receipt. '
    + 'Keep all locked criteria and independent checks.\n'
}
