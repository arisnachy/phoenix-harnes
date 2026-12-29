import { createHash, randomUUID } from 'node:crypto'
import { defineTool, ToolArgsError, type JsonValue, type ToolDefinition } from '@phoenix-ai/dsh-tools'
import type { AdaptiveCognitiveAssembly } from './adaptive-cognitive-guidance.ts'

// Native implementation of the Qwen Live Delivery lifecycle. No external
// process, ambient filesystem access, additional provider or remote endpoint.
interface Delivery {
  id: string
  plan: string
  deadline: number
  version: number
  closed: boolean
  snapshot?: { title: string; content: string; sha256: string }
}

declare module '@phoenix-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Session-local immutable text deliveries and task boundaries. */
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
    state: item.closed ? 'closed' : Date.now() >= item.deadline ? 'expired' : 'active',
    ...(item.snapshot ? { title: item.snapshot.title, sha256: item.snapshot.sha256 } : {}),
  }
}

type Session = NonNullable<AdaptiveCognitiveAssembly['agent']>['session']
function latest(session: Session, id?: string): Delivery | undefined {
  let stopped = false
  for (let i = session.events.length - 1; i >= 0; i--) {
    const row = session.events[i]
    if (row?.type === 'turn/end' && row.data.reason.kind === 'aborted' && row.data.reason.reason.kind === 'user') stopped = true
    if (row?.type !== 'hardness/delivery') continue
    if (id === undefined || row.data.id === id) return stopped ? { ...row.data, closed: true } : row.data
  }
  return undefined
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
      parameters: { plan: { type: 'string', required: true }, minutes: { type: 'number', required: true } }, output,
      execute({ plan, minutes }, { agent, signal }) {
        signal.throwIfAborted()
        if (!agent) fail('A live session is required.')
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) fail('Use 1–10080 minutes.')
        const previous = latest(agent.session)
        if (previous && !previous.closed && Date.now() < previous.deadline) return Promise.resolve(receipt(previous))
        const item = { id: randomUUID(), plan: field(plan, 1200), version: 0, deadline: Date.now() + minutes * 60000, closed: false }
        agent.session.append('hardness/delivery', item)
        return Promise.resolve(receipt(item))
      },
    }),
    defineTool({
      name: 'ld_publish', description: 'Save a complete usable text or code version in this chat. Never include secrets. No external publication or execution.',
      parameters: { ...cursor, title: { type: 'string', required: true }, content: { type: 'string', required: true },
        plan: { type: 'string', description: 'Updated remaining plan after feedback.' } },
      output: {
        ...output,
        presentationMeta: (args, value) => ({
          artifact: { id: 'delivery-' + args.id + '-' + String(value.version), mime: 'text/plain',
            title: 'v' + String(value.version) + ' · ' + String(value.title), data: args.content },
        }),
      },
      execute(args, { agent, signal }) {
        signal.throwIfAborted()
        if (!agent) fail('A live session is required.')
        const prior = writable(agent.session, args.id, args.version)
        if (Date.now() >= prior.deadline) fail('Budget expired. Retain existing deliveries and stop.')
        const content = field(args.content, 32000)
        const sha256 = createHash('sha256').update(content).digest('hex')
        if (prior.snapshot?.sha256 === sha256) return Promise.resolve(receipt(prior))
        const item = { ...prior, plan: field(args.plan ?? prior.plan, 1200), version: prior.version + 1,
          snapshot: { title: field(args.title, 160), content, sha256 } }
        agent.session.append('hardness/delivery', item)
        return Promise.resolve(receipt(item))
      },
    }),
    defineTool({
      name: 'ld_status', description: 'Inspect current live delivery. Supply id for an earlier task and version to read a saved text snapshot.',
      parameters: { id: { type: 'string' }, version: { type: 'number' } }, output,
      execute({ id, version }, { agent }) {
        if (!agent) fail('A live session is required.')
        const item = latest(agent.session, id)
        if (!item) return Promise.resolve<Record<string, JsonValue>>({ state: 'missing' })
        if (version === undefined) return Promise.resolve(receipt(item))
        const row = agent.session.events.find(e => e.type === 'hardness/delivery' && e.data.id === item.id
          && e.data.version === version && e.data.snapshot !== undefined)
        if (row?.type !== 'hardness/delivery' || !row.data.snapshot) fail('Unknown version.')
        return Promise.resolve({ ...receipt(item), requestedVersion: version, snapshot: { ...row.data.snapshot } })
      },
    }),
    defineTool({
      name: 'ld_done', description: 'Close live delivery at the current version. Closing does not certify quality or success.',
      parameters: cursor, output,
      execute({ id, version }, { agent, signal }) {
        signal.throwIfAborted()
        if (!agent) fail('A live session is required.')
        const item = { ...writable(agent.session, id, version), closed: true }
        delete item.snapshot
        agent.session.append('hardness/delivery', item)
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
      + 'Publish useful changes via ld_publish, show each version to the user, verify separately. Close with ld_done when finished.'
  }
  if (!/\b(?:entregas? (?:en vivo|por etapas|continuas?|incrementales?)|live delivery|ld_begin)\b/iu.test(incomingUserText ?? '')) return ''
  return 'For requested live delivery use ld_begin (default 30 minutes unless specified), ld_publish for each complete text/code version, '
    + 'ld_status to retrieve versions, ld_done to close. Use tool_search by exact name if needed. Present each result immediately in chat. Honor steering, stop and permissions. '
    + 'Do not publish externally or claim verification without tests.'
}
