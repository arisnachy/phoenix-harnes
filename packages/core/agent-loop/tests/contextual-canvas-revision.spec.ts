import { mkdtemp, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import LocalFileSystem from '@phoenix-ai/dsh-fs-local'
import * as FsPolicy from '@phoenix-ai/dsh-fs-observation-policy'
import * as ToolFs from '@phoenix-ai/dsh-tool-fs'
import { expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage, type StreamChunk } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture } from '@phoenix-ai/dsh-tools'
import { createPhoenixCanvasTool } from '../../../hardness/adapters/src/canvas-tool.ts'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

const create = 'Crea un simulador interactivo de un péndulo con controles para longitud y gravedad.'
const revise = 'La prueba funcional de tu interfaz pasó. Corrige tu interfaz y entrega directamente la nueva versión funcional en Canvas.'
const source = '<main><input type="range"><output>1</output></main>'
const updated = '<main><input type="range"><output>2</output></main>'
// Local Spanish/public text guards coalesce unpunctuated prose. Real
// reasoning deltas pass through both guards and become canonical log events.
function longReasoningResponse(): StreamChunk[] {
  const reasoning = 'x'.repeat(1450)
  return [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    ...Array.from(reasoning, (text): StreamChunk => ({ type: 'reasoning-delta', index: 0, text })),
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'Listo.' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'Listo.' } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 1451 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}
function artifactOf(meta: unknown): unknown {
  return meta !== null && typeof meta === 'object' && !Array.isArray(meta) && 'artifact' in meta ? meta.artifact : undefined
}

it.each(['revision', 'revoked', 'website', 'unrelated', 'plugin', 'negated', 'conflicting-negation', 'fork'] as const)('native contextual Canvas offer: %s', async (mode) => {
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.tools.register(createPhoenixCanvasTool())
    for (let i = 0; i < 20; i++) ctx.tools.register(defineContentToolFixture({
      name: `mcp__fixture__unused_${i}`, description: 'Unrelated fixture', parameters: {},
      execute: () => { throw Error('Do not execute unrelated tools') },
    }))
    const script: ConstructorParameters<typeof MockAdapter>[0] = [
      toolCallResponse('first-canvas', 'phoenix_canvas', { title: 'Pendulum', html: source, purpose: mode === 'website' ? 'website' : 'mini-app' }),
    ]
    if (mode === 'website') script.push(textResponse('Preview only.'))
    const adapter = new MockAdapter(script)
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    const agent = ctx.agentLoop.create(SessionId('canvas-revision-qa'), { provider: 'phoenix-local', model: 'phoenix-local' })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: create }] }))
    await agent.whenIdle()
    expect(adapter.requests[0]?.tools?.map(tool => tool.name)).toContain('phoenix_canvas')
    const first = agent.session.events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'first-canvas')
    expect(first?.type).toBe('tool/result')
    expect(first?.type === 'tool/result' ? artifactOf(first.data.meta) : undefined).toMatchObject({ id: 'phoenix-canvas:first-canvas', data: source })
    if (mode === 'revoked') agent.ctx.tools.restrict({ deny: ['phoenix_canvas'] })
    const target = mode === 'fork' ? (await ctx.agents.create({
      sessionId: SessionId('canvas-revision-fork-qa'), seed: [...agent.session.events],
      meta: { parentSession: agent.session.id, seedLength: agent.session.events.length },
      agentOptions: { provider: 'phoenix-local', model: 'phoenix-local' },
    })).agent : agent
    if (mode === 'fork') expect(target.session.firstLiveSeq).toBe(agent.session.events.length)
    const before = adapter.requests.length
    script.push(options => mode === 'revision' && options.tools?.some(tool => tool.name === 'phoenix_canvas')
      ? toolCallResponse('second-canvas', 'phoenix_canvas', { title: 'Pendulum revised', html: updated, purpose: 'mini-app' })
      : textResponse('Fixture finished.'))
    target.followup(createUserMessage({ source: mode === 'plugin' ? { kind: 'plugin', plugin: 'fixture' } : { kind: 'user' },
      content: [{ type: 'text', text: mode === 'unrelated' ? 'Hola, ¿cómo estás?' : mode === 'negated' ? 'Corrige tu interfaz pero no uses Canvas.' : mode === 'conflicting-negation' ? 'Corrige tu interfaz y entregala en Canvas, pero no quiero Canvas.' : revise }] }))
    await target.whenIdle()
    const offered = adapter.requests[before]?.tools?.map(tool => tool.name) ?? []
    expect(offered).toContain('tool_search')
    expect(offered.includes('phoenix_canvas')).toBe(mode === 'revision')
    const second = target.session.events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'second-canvas')
    if (mode === 'revision') expect(second?.type === 'tool/result' ? artifactOf(second.data.meta) : undefined).toMatchObject({ id: 'phoenix-canvas:second-canvas', data: updated })
    else expect(second).toBeUndefined()
    expect(agent.session.events.some(event => event.type === 'tool/call' && event.data.name === 'tool_search')).toBe(false)
  } finally { await ctx.fiber.dispose() }
})

it.each(['receipt', 'unrelated', 'inline-same', 'inline-other', 'multiple-canvas', 'forged', 'long-stream-revision'] as const)('native write and Canvas contextual revision: %s', async (mode) => {
  const ctx = new Context()
  const dir = await mkdtemp(join(tmpdir(), 'canvas-revision-receipt-'))
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(LocalFileSystem, { cwd: dir })
    await ctx.plugin(FsPolicy)
    await ctx.plugin(ToolFs)
    ctx.tools.register(createPhoenixCanvasTool())
    for (let i = 0; i < 20; i++) ctx.tools.register(defineContentToolFixture({
      name: `mcp__fixture__unused_${i}`, description: 'Unrelated fixture', parameters: {},
      execute: () => { throw Error('Do not execute unrelated tools') },
    }))
    const script: ConstructorParameters<typeof MockAdapter>[0] = [
      toolCallResponse('discover-write', 'tool_search', { names: ['write', 'phoenix_canvas'] }),
      toolCallResponse('first-write', 'write', { file_path: 'fixture.html', content: source, create_only: true }),
    ]
    const adapter = new MockAdapter(script)
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    const agent = ctx.agentLoop.create(SessionId('canvas-revision-receipt-qa'), { provider: 'phoenix-local', model: 'phoenix-local' }, { cwd: dir })
    ctx.on('tools/result', (exec, result) => {
      if (exec.agent !== agent || exec.name !== 'write' || result.isError) return
      const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n')
      const handle = /Canvas receipt: (canvas:[a-f0-9-]{36})/u.exec(text)?.[1]
      if (!handle) throw Error('Fixture receipt not issued')
      const args = mode === 'inline-same' || mode === 'inline-other'
        ? { html: mode === 'inline-same' ? source : updated }
        : { receipt_id: mode === 'forged' ? 'canvas:00000000-0000-0000-0000-000000000000' : handle }
      script.push(toolCallResponse('first-canvas', 'phoenix_canvas', { title: 'Pendulum', ...args, purpose: 'mini-app', continueAfterDisplay: true }))
      if (mode === 'multiple-canvas') script.push(toolCallResponse('extra-canvas', 'phoenix_canvas', { title: 'Other', html: updated, purpose: 'mini-app' }))
      script.push(mode === 'long-stream-revision' ? longReasoningResponse() : textResponse('Fixture settled.'))
    })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: create }] }))
    await agent.whenIdle()
    expect(agent.session.events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'first-write')).toMatchObject({ data: { meta: { artifact: { mime: 'text/html', data: source } } } })
    const first = agent.session.events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'first-canvas')
    if (mode !== 'forged') expect(first).toMatchObject({ data: { meta: { artifact: { id: 'phoenix-canvas:first-canvas', data: mode === 'inline-other' ? updated : source } } } })
    else expect(first?.type === 'tool/result' ? artifactOf(first.data.meta) : undefined).toBeUndefined()
    if (mode === 'long-stream-revision') {
      const streamed = agent.session.events.filter(event => event.type === 'assistant/chunk'
        && event.seq > (first?.seq ?? 0) && event.data.chunk.type === 'reasoning-delta')
      expect(streamed.length).toBeGreaterThan(1400)
    }
    const before = adapter.requests.length
    const boundary = agent.session.events.length
    script.push(options => (mode === 'receipt' || mode === 'long-stream-revision') && options.tools?.some(tool => tool.name === 'phoenix_canvas')
      ? toolCallResponse('second-canvas', 'phoenix_canvas', { title: 'Revised', html: updated, purpose: 'mini-app' })
      : textResponse('Fixture finished.'))
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: mode === 'unrelated' ? 'Hola' : revise }] }))
    await agent.whenIdle()
    expect(adapter.requests[before]?.tools?.map(tool => tool.name).includes('phoenix_canvas')).toBe(mode === 'receipt' || mode === 'long-stream-revision')
    if (mode === 'receipt' || mode === 'long-stream-revision') expect(agent.session.events.slice(boundary).find(event => event.type === 'tool/result' && event.data.message.source.callId === 'second-canvas')).toMatchObject({ data: { meta: { artifact: { data: updated } } } })
    expect(agent.session.events.slice(boundary).some(event => event.type === 'tool/call' && event.data.name === 'tool_search')).toBe(false)
  } finally {
    await ctx.fiber.dispose()
    await unlink(join(dir, 'fixture.html')).catch(() => undefined)
    await rmdir(dir)
  }
})
