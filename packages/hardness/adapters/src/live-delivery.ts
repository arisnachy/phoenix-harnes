import { createHash, randomUUID } from 'node:crypto'
import { defineTool, ToolArgsError, type JsonValue, type ToolDefinition } from '@phoenix-ai/dsh-tools'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { AdaptiveCognitiveAssembly } from './adaptive-cognitive-guidance.ts'

// Native implementation of the Qwen Live Delivery lifecycle. No external
// process, ambient filesystem access, additional provider or remote endpoint.
type FigureNote = { artifact_id: string; caption?: string; source?: string; note?: string }
type DeliveryVisual = {
  id: string
  title: string
  data: Record<string, JsonValue>
  caption?: string
  source?: string
  note?: string
}
interface Delivery {
  id: string
  plan: string
  goalId?: string
  deadline: number
  version: number
  closed: boolean
  publicationRequestSha256?: string
  snapshot?: { title: string; content: string; sha256: string; visuals?: DeliveryVisual[] }
}

declare module '@phoenix-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Session-local immutable document and visual deliveries and task boundaries. */
    'hardness/delivery': Delivery
  }
}

function fail(reason: string): never { throw new ToolArgsError([reason]) }

function field(value: string, limit: number): string {
  if (!value.trim() || value.length > limit) fail('Expected nonempty text within ' + String(limit) + ' characters.')
  return value
}

function receipt(item: Delivery): Record<string, JsonValue> {
  return {
    id: item.id, plan: item.plan, version: item.version, deadline: item.deadline,
    ...(item.goalId ? { goalId: item.goalId } : {}),
    state: item.closed ? 'closed' : Date.now() >= item.deadline ? 'expired' : 'active',
    ...(item.snapshot ? { title: item.snapshot.title, sha256: item.snapshot.sha256 } : {}),
  }
}

type DeliveryAgent = NonNullable<AdaptiveCognitiveAssembly['agent']>
type Session = DeliveryAgent['session']
async function persistDelivery(agent: Agent): Promise<void> {
  if (!await agent.ctx.sessions.flush(agent.session)) fail('Durable session storage is unavailable.')
}
/** Only image blocks actually delivered in the current conversation can be embedded. */
function observedImages(session: Session): DeliveryVisual[] {
  const found = new Map<string, DeliveryVisual>()
  for (const event of session.events) {
    if (event.type !== 'user/message' && event.type !== 'tool/result') continue
    if (event.type === 'user/message' && event.data.source.kind !== 'user') continue
    if (event.type === 'tool/result' && (event.data.error || event.data.message.content[0]?.isError)) continue
    const blocks = event.type === 'user/message' ? event.data.content : event.data.message.content[0]?.content ?? []
    for (const block of blocks) {
      if (block.type !== 'image') continue
      const a = block.attachment
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(a.mediaType)
        || a.bytes <= 0 || a.width <= 0 || a.height <= 0) continue
      const id = String(a.attachmentId)
      found.set(id, { id, title: a.name ?? 'Image', data: { visualType: 'image', attachment: {
        attachmentId: id, mediaType: a.mediaType, bytes: a.bytes, width: a.width, height: a.height,
      } } })
    }
  }
  return [...found.values()]
}

/** Resolve only previously observed attachment or native chart/table receipts in this conversation. */
function resolveVisuals(session: Session, ids: readonly string[]): DeliveryVisual[] {
  if (ids.length > 6 || new Set(ids).size !== ids.length) fail('Use at most six distinct native visual IDs.')
  const images = observedImages(session)
  const visuals = ids.map((id) => {
    const image = images.find(candidate => candidate.id === id)
    if (image) return image
    if (!id.startsWith('phoenix-visual:') || id.length > 240) fail('Expected an observed native visual ID.')
    const result = session.events.findLast(event => event.type === 'tool/result'
      && 'phoenix-visual:' + String(event.data.message.source.callId) === id)
    if (result?.type !== 'tool/result' || result.data.error || result.data.message.content[0]?.isError) fail('Unknown or failed visual receipt in this conversation.')
    const call = session.events.findLast(event => event.type === 'tool/call'
      && event.data.callId === result.data.message.source.callId)
    if (call?.type !== 'tool/call' || call.data.name !== 'phoenix_visualize') fail('Not a native visual receipt.')
    const meta = result.data.meta
    if (!record(meta) || !record(meta.artifact)) fail('Missing native visual presentation.')
    const artifact = meta.artifact
    if (artifact.id !== id || artifact.mime !== 'application/vnd.phoenix.visual+json'
      || artifact.executable !== false || typeof artifact.title !== 'string' || !record(artifact.data)
      || !['chart', 'table'].includes(String(artifact.data.visualType))) fail('Only native nonexecutable charts and tables are supported.')
    return { id, title: field(artifact.title, 240), data: structuredClone(artifact.data) }
  })
  if (JSON.stringify(visuals).length > 180000) fail('Visual bundle is too large; select fewer figures or rows.')
  return visuals
}
function annotatedVisuals(visuals: DeliveryVisual[], notes: readonly FigureNote[] | undefined): DeliveryVisual[] {
  if (!notes) return visuals
  if (notes.length > 6 || new Set(notes.map(note => note.artifact_id)).size !== notes.length
    || notes.some(note => !visuals.some(visual => visual.id === note.artifact_id))) fail('Notes must reference unique figures in this delivery.')
  return visuals.map((visual) => {
    const note = notes.find(item => item.artifact_id === visual.id)
    return !note ? visual : { ...visual,
      ...(note.caption ? { caption: field(note.caption, 600) } : {}),
      ...(note.source ? { source: field(note.source, 500) } : {}),
      ...(note.note ? { note: field(note.note, 800) } : {}),
    }
  })
}
function record(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function publishReceipt(item: Delivery): Record<string, JsonValue> {
  return { ...receipt(item), ...(item.snapshot?.visuals ? {
    presentation: { document: item.snapshot.content, visuals: item.snapshot.visuals },
  } : {}) }
}

function latest(session: Session, id?: string): Delivery | undefined {
  let stopped = false
  for (let i = session.events.length - 1; i >= 0; i--) {
    const row = session.events[i]
    if (row?.type === 'turn/end' && row.data.reason.kind === 'aborted'
      && row.data.reason.reason.kind === 'user' && row.data.steering !== true) stopped = true
    if (row?.type !== 'hardness/delivery') continue
    if (id === undefined || row.data.id === id) return stopped ? { ...row.data, closed: true } : row.data
  }
  return undefined
}

/** Bind only the authorized Goal newly created by the current human turn. */
function currentTurnGoal(session: Session, id: string): boolean {
  const start = session.events.findLastIndex(event => event.type === 'turn/start')
  if (start < 0) return false
  const turn = session.events.slice(start + 1)
  if (turn.some(event => event.type === 'turn/end')) return false
  const human = turn.findLastIndex(event => event.type === 'user/message'
    && event.data.source.kind === 'user')
  if (human < 0) return false
  const goal = turn.slice(human + 1).findLast(event => (event.type as string) === 'goal/change')
  const data: unknown = goal?.data
  if (typeof data !== 'object' || data === null || !('operation' in data)
    || data.operation !== 'create' || !('goal' in data)) return false
  const snapshot: unknown = data.goal
  return typeof snapshot === 'object' && snapshot !== null && 'id' in snapshot
    && snapshot.id === id && 'phase' in snapshot && snapshot.phase === 'active'
}

function writable(session: Session, id: string, version: number): Delivery {
  const item = latest(session)
  if (!item || item.id !== id || item.closed || item.version !== version) fail('Inactive or stale delivery. Check ld_status.')
  return item
}

const output = {
  schema: { type: 'object', additionalProperties: true } as const,
  render: (_args: unknown, value: Record<string, JsonValue>) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}
const cursor = {
  id: { type: 'string', required: true, description: 'Conversation delivery ID from ld_begin.' },
  version: { type: 'number', required: true, description: 'Current version from ld_status.' },
} as const

/** Provider-neutral delivery tools. All writes remain in the caller session. */
export function liveDeliveryTools(): ToolDefinition[] {
  return [
    defineTool({
      name: 'ld_begin', description: 'Begin live delivery for an iterative task. Budget in minutes, up to seven days. Does not schedule background work.',
      parameters: { plan: { type: 'string', required: true }, minutes: { type: 'number', required: true },
        goal_id: { type: 'string', description: 'Optional exact Goal created in the current explicitly authorized human turn; binds automatic continuation to this delivery deadline.' } }, output,
      async execute({ plan, minutes, goal_id }, { agent, signal }) {
        signal.throwIfAborted()
        if (!agent) fail('A live session is required.')
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) fail('Use 1–10080 minutes.')
        const previous = latest(agent.session)
        if (previous && !previous.closed && Date.now() < previous.deadline) {
          if (goal_id !== undefined && previous.goalId !== goal_id) fail('Active delivery has a different Goal.')
          await persistDelivery(agent)
          return receipt(previous)
        }
        if (goal_id !== undefined && !currentTurnGoal(agent.session, goal_id)) fail('Goal must be newly created in the current human turn.')
        const item = { id: randomUUID(), plan: field(plan, 1200), version: 0, deadline: Date.now() + minutes * 60000,
          closed: false, ...(goal_id ? { goalId: goal_id } : {}) }
        agent.session.append('hardness/delivery', item)
        await persistDelivery(agent)
        return Promise.resolve(receipt(item))
      },
    }),
    defineTool({
      name: 'ld_publish', description: 'Save a complete usable document/code version in this chat. Include native charts/tables and observed images via artifact_ids; use figure_notes for captions, source and explanatory notes. Never include secrets. No external publication or execution.',
      parameters: { ...cursor, title: { type: 'string', description: 'Required for the first release; revisions may retain the previous title.' }, content: { type: 'string', required: true },
        plan: { type: 'string', description: 'Updated remaining plan after feedback.' },
        artifact_ids: { type: 'array', items: { type: 'string' }, description: 'Exact IDs of up to six prior native chart/table or observed image receipts; omit to retain figures, [] to remove.' },
        figure_notes: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
          artifact_id: { type: 'string', required: true }, caption: { type: 'string' },
          source: { type: 'string' }, note: { type: 'string' },
        } }, description: 'Scientific figure/table captions, authentic source and notes (units, sample size, limitations). Never invent a source.' } },
      output: {
        ...output,
        render: (_args, value) => {
          const { presentation: _presentation, ...summary } = value
          return [{ type: 'text', text: JSON.stringify(summary) }]
        },
        presentationMeta: (args, value) => ({
          artifact: { id: 'delivery-' + args.id + '-' + String(value.version), mime: value.presentation ? 'application/vnd.phoenix.delivery+json' : 'text/plain',
            title: 'v' + String(value.version) + ' · ' + String(value.title), data: value.presentation ?? args.content, executable: false },
        }),
      },
      async execute(args, { agent, signal }) {
        signal.throwIfAborted()
        if (!agent) fail('A live session is required.')
        const requestSha = createHash('sha256').update(JSON.stringify([
          args.id, args.version, args.title, args.content, args.plan, args.artifact_ids,
          args.figure_notes?.map(note => [note.artifact_id, note.caption, note.source, note.note]),
        ])).digest('hex')
        const current = latest(agent.session)
        // A receipt can be lost after the immutable version was durably appended.
        // Retry only its exact request against the immediately preceding version.
        if (current?.id === args.id && !current.closed && Date.now() < current.deadline
          && current.version === args.version + 1 && current.publicationRequestSha256 === requestSha) {
          await persistDelivery(agent)
          return publishReceipt(current)
        }
        const prior = writable(agent.session, args.id, args.version)
        if (Date.now() >= prior.deadline) fail('Budget expired. Retain existing deliveries and stop.')
        const content = field(args.content, 32000)
        const selected = args.artifact_ids === undefined ? prior.snapshot?.visuals ?? []
          : resolveVisuals(agent.session, args.artifact_ids)
        const visuals = annotatedVisuals(selected, args.figure_notes)
        if (/\b(?:gr[aá]ficos? en texto|ascii charts?|text charts?)\b/iu.test(content) && /[█▓▒■]{3,}/u.test(content)) {
          fail('Replace the text-block graphs with real phoenix_visualize charts (continueAfterDisplay=true), then publish exact artifact_ids and captions.')
        }
        const sha256 = createHash('sha256').update(visuals.length ? JSON.stringify({ document: content, visuals }) : content).digest('hex')
        const title = field(args.title ?? prior.snapshot?.title ?? '', 160)
        const plan = field(args.plan ?? prior.plan, 1200)
        if (prior.snapshot?.sha256 === sha256 && prior.snapshot.title === title && prior.plan === plan) {
          await persistDelivery(agent)
          return publishReceipt(prior)
        }
        const item = { ...prior, plan, version: prior.version + 1, publicationRequestSha256: requestSha,
          snapshot: { title, content, sha256, ...(visuals.length ? { visuals } : {}) } }
        agent.session.append('hardness/delivery', item)
        await persistDelivery(agent)
        return Promise.resolve(publishReceipt(item))
      },
    }),
    defineTool({
      name: 'ld_status', description: 'Inspect current live delivery. Supply id for an earlier task and version to read a saved text snapshot.',
      parameters: { id: { type: 'string' }, version: { type: 'number' }, available_images: { type: 'boolean', description: 'List observed image IDs for embedding, without loading image bytes.' } }, output,
      async execute({ id, version, available_images }, { agent }) {
        if (!agent) fail('A live session is required.')
        const item = latest(agent.session, id)
        const images: Record<string, JsonValue> = available_images
          ? { images: observedImages(agent.session).slice(-12).map(image => ({ id: image.id, title: image.title })) } : {}
        if (!item) return Promise.resolve<Record<string, JsonValue>>({ state: 'missing', ...images })
        await persistDelivery(agent)
        if (version === undefined) return { ...receipt(item), ...images }
        const row = agent.session.events.find(e => e.type === 'hardness/delivery' && e.data.id === item.id
          && e.data.version === version && e.data.snapshot !== undefined)
        if (row?.type !== 'hardness/delivery' || !row.data.snapshot) fail('Unknown version.')
        return Promise.resolve({ ...receipt(item), requestedVersion: version, snapshot: { ...row.data.snapshot }, ...images })
      },
    }),
    defineTool({
      name: 'ld_done', description: 'Close live delivery at the current version. Closing does not certify quality or success.',
      parameters: cursor, output,
      async execute({ id, version }, { agent, signal }) {
        signal.throwIfAborted()
        if (!agent) fail('A live session is required.')
        const current = latest(agent.session)
        if (current?.id === id && current.closed && current.version === version) {
          await persistDelivery(agent)
          return receipt(current)
        }
        const item = { ...writable(agent.session, id, version), closed: true }
        delete item.snapshot
        agent.session.append('hardness/delivery', item)
        await persistDelivery(agent)
        return Promise.resolve(receipt(item))
      },
    }),
  ]
}

/** Route only requests for iterative work and active, scoped deliveries. */
export function deliveryPrompt({ agent, incomingUserText }: AdaptiveCognitiveAssembly): string {
  const item = agent && latest(agent.session)
  if (item && !item.closed && Date.now() < item.deadline) {
    return 'Live delivery ' + item.id + ' v' + String(item.version) + '. Check ld_status before resuming. Use tool_search by exact name if needed. '
      + 'Follow the latest user instructions. Pause on unrelated requests, stop on cancellation. '
      + (item.goalId ? 'The exact linked Goal is bounded by this delivery deadline. Continue through its native driver, never create another Goal for it. ' : '')
      + 'Publish useful changes via ld_publish; for charts/tables first call phoenix_visualize with continueAfterDisplay=true and use its exact artifact ID in artifact_ids. Use ld_status available_images=true for real image references; use figure_notes for numbered captions, real sources and units/limitations. Do not write Markdown image placeholders or number captions; the viewer inserts and numbers native figures. Supply source and note separately. Never draw charts in ASCII. Publish with the CURRENT version (not next), then use returned version for ld_done if finished; no repeated ld_status. Close with ld_done when finished.'
  }
  if (!/\b(?:entregas? (?:en vivo|por etapas|continuas?|incrementales?)|live delivery|ld_begin)\b/iu.test(incomingUserText ?? '')) return ''
  return 'For requested live delivery use ld_begin (default 30 minutes unless specified), ld_publish for each complete text/code version, '
    + 'If the direct human explicitly activates live delivery for autonomous continuation, first use create_goal and pass its exact id as goal_id to ld_begin in the same turn. Never infer autonomous permission from a mention. '
    + 'For charts/tables use phoenix_visualize with continueAfterDisplay=true, then its returned artifact ID in ld_publish artifact_ids. Include observed images via ld_status available_images=true and artifact_ids. For every scientific figure/table supply figure_notes caption, actual source and units/limitations. Do not write Markdown image placeholders or number captions; the viewer inserts and numbers native figures. Never use ASCII charts. Publish with the CURRENT version (not next). ld_status retrieves versions; ld_done closes using the version from the last publication receipt. Use tool_search by exact name if needed. Present each result immediately in chat. Honor steering, stop and permissions. '
    + 'Do not publish externally or claim verification without tests.'
}
