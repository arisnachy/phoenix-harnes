import { projectDelivery } from './delivery.ts'
import { projectProgress } from './progress.ts'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { createUserMessage } from '@phoenix-ai/dsh-llm'
import type { Pairings } from './protocol.ts'

type Action = ReturnType<Pairings['authorize']>

/** Use only a workspace-scoped resolver. Never return raw history, tool arguments or reasoning. */
export function sessionDispatch(workspace: string, resolve: (session: string) => Agent | undefined, message: typeof createUserMessage) {
  return async (input: Action) => {
    if (input.workspace !== workspace) throw new Error('Workspace mismatch')
    const agent = resolve(input.session)
    if (!agent || agent.id !== input.session) throw new Error('Session unavailable')
    if (input.command.kind === 'session.stop') {
      if (agent.status === 'idle') return { status: 'idle' }
      agent.cancel({ kind: 'user' })
      return { status: 'stop-requested' }
    }
    if (input.command.kind === 'chat.send') {
      const request = message({ content: [{ type: 'text', text: input.command.text }], source: { kind: 'user' } })
      if (agent.status === 'running') agent.steer(request)
      else agent.followup(request)
      return { status: 'queued', id: request.id }
    }
    if (input.command.kind !== 'session.read') throw new Error('Unsupported session action')
    const visible = new Set(agent.session.surface.nodes.slice(-100))
    const messages: ({ seq: number; role: string; text: string } & Partial<NonNullable<ReturnType<typeof projectDelivery>>>)[] = []
    for (const row of agent.session.events) {
      if (!visible.has(row.seq)) continue
      if (row.type === 'tool/result') {
        const delivery = !row.data.error && projectDelivery(row.data.meta)
        if (delivery) messages.push({ seq: row.seq, role: 'delivery', ...delivery })
        continue
      }
      const human = row.type === 'user/message' && row.data.source.kind === 'user'
      const content = row.type === 'assistant/message' ? row.data.message.content : human ? row.data.content : undefined
      if (!content) continue
      const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      if (text) messages.push({ seq: row.seq, role: human ? 'user' : 'assistant', text })
    }
    const progress = projectProgress(agent.session.events, agent.status)
    return { status: agent.status, messages, ...(progress ? { progress } : {}) }
  }
}
