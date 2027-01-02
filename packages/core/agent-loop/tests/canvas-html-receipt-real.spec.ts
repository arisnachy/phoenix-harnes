import { createHash } from 'node:crypto'
import { mkdtemp, unlink, rmdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { CanvasReceiptAuthority } from '../../tools/src/canvas-receipt-authority.ts'
import { Context } from '@phoenix-ai/cordis'
import { bindScopeParent, createScope, type Scope } from '@phoenix-ai/dsh-scope'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage, type StreamChunk } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import LocalFileSystem from '@phoenix-ai/dsh-fs-local'
import * as FsPolicy from '@phoenix-ai/dsh-fs-observation-policy'
import * as ToolFs from '@phoenix-ai/dsh-tool-fs'
import { createPhoenixCanvasTool } from '../../../hardness/adapters/src/canvas-tool.ts'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

const html = '<!doctype html><main>Exact receipt</main><!--' + 'x'.repeat(14875) + '-->'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
function artifactData(meta: unknown): string {
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta) || !('artifact' in meta)) return ''
  const artifact = meta.artifact
  return artifact !== null && typeof artifact === 'object' && !Array.isArray(artifact) && 'data' in artifact && typeof artifact.data === 'string'
    ? artifact.data : ''
}

it.each(['once', 'duplicate', 'stale', 'forged', 'revoked', 'cross-session', 'both', 'wrong-purpose',
  'restored-write', 'restored-canvas', 'restored-global', 'restored-during-write', 'unrelated', 'capture-failure', 'complete-failure',
  'ancestor-restored', 'ancestor-during-write', 'ancestor-unrelated', 'ancestor-rebound', 'stream-happy', 'stream-repair'] as const)('native Canvas receipt: %s', async (mode) => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-real-receipt-'))
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    expect('captureNativeCanvasWrite' in ctx.tools).toBe(false)
    expect('consumeNativeCanvasWrite' in ctx.tools).toBe(false)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(LocalFileSystem, { cwd: dir })
    await ctx.plugin(FsPolicy)
    await ctx.plugin(ToolFs)
    const canvas = createPhoenixCanvasTool()
    const unregisterCanvas = ctx.tools.register(canvas)
    const script = [toolCallResponse('write-1', 'write', { file_path: 'fixture.html', content: html, create_only: true })]
    ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
    const agent = ctx.agentLoop.create(SessionId('canvas-receipt-real'), { provider: 'mock', model: 'mock' }, { cwd: dir })
    // A real AgentLoop root can inherit a standing preset's registry layer; ownership roots and scope ancestry differ.
    const standingKey = { preset: 'fixture-standing' }
    let standing!: Scope
    await ctx.plugin(Object.assign((inner: Context) => { standing = createScope(inner, standingKey) }, { inject: ['tools', 'systemPrompt'] }))
    const binding = bindScopeParent(agent, standingKey)
    const replacement = { preset: 'fixture-replacement' }
    let handle = ''
    let writeSuccess = false
    let writeText = ''
    let artifactHash = ''
    if (mode === 'restored-during-write' || mode === 'ancestor-during-write') ctx.on('fs/observed', (_target, _observation, exec) => {
      if (exec && 'agent' in exec && exec.agent === agent && 'name' in exec && exec.name === 'write') {
        if (mode === 'ancestor-during-write') standing.ctx.tools.restrict({ deny: ['write'] })()
        else agent.ctx.tools.restrict({ deny: ['write'] })()
      }
    })
    const fault = mode === 'capture-failure'
      ? vi.spyOn(CanvasReceiptAuthority.prototype, 'capture').mockImplementation(() => { throw Error('fixture capture') })
      : mode === 'complete-failure'
        ? vi.spyOn(CanvasReceiptAuthority.prototype, 'complete').mockImplementation(() => { throw Error('fixture completion') })
        : undefined
    const receipts: string[] = []
    let failures = 0
    const call = (id: string) => toolCallResponse(id, 'phoenix_canvas', { title: 'Fixture', purpose: mode === 'wrong-purpose' ? 'website' : 'mini-app', receipt_id: handle, continueAfterDisplay: true, ...(mode === 'both' ? { html } : {}) })
    const stop = ctx.on('tools/result', (exec, result) => {
      if (exec.agent !== agent && exec.agent?.id !== SessionId('other-receipt-qa')) return
      if (exec.name === 'write' && !result.isError) {
        writeSuccess = true
        const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n')
        writeText = text
        artifactHash = hash(artifactData(result.meta))
        handle = /Canvas receipt: (canvas:[a-f0-9-]{36})/u.exec(text)?.[1] ?? ''
        if (mode === 'forged') handle = 'canvas:00000000-0000-0000-0000-000000000000'
        if (mode === 'revoked') agent.ctx.tools.restrict({ deny: ['write'] })
        if (mode === 'restored-write') agent.ctx.tools.restrict({ deny: ['write'] })()
        if (mode === 'restored-canvas') agent.ctx.tools.restrict({ deny: ['phoenix_canvas'] })()
        if (mode === 'restored-global') { unregisterCanvas(); ctx.tools.register(canvas) }
        if (mode === 'ancestor-restored') standing.ctx.tools.restrict({ deny: ['write'] })()
        if (mode === 'ancestor-unrelated') standing.ctx.tools.restrict({ deny: ['read'] })()
        if (mode === 'ancestor-rebound') binding.rebind(replacement)
        if (mode === 'unrelated') agent.ctx.tools.restrict({ deny: ['read'] })()
        if (mode === 'capture-failure' || mode === 'complete-failure' || mode === 'restored-during-write' || mode === 'ancestor-during-write') { script.push(textResponse('write committed')); return }
        if (mode === 'stream-happy' || mode === 'stream-repair') {
          const response = toolCallResponse(mode === 'stream-happy' ? 'canvas-1' : 'missing-title', 'phoenix_canvas', {
            ...(mode === 'stream-happy' ? { title: 'Fixture', continueAfterDisplay: true } : {}), purpose: 'mini-app', receipt_id: handle,
          }, 'x'.repeat(460))
          script.push(response.flatMap<StreamChunk>(chunk => chunk.type === 'text-delta'
            ? Array.from(chunk.text, text => ({ ...chunk, text })) : [chunk]),
          ...(mode === 'stream-repair' ? [call('canvas-1')] : []), call('canvas-2'), textResponse('done'))
        } else if (mode === 'stale' || mode === 'cross-session') script.push(textResponse('written'))
        else script.push(call('canvas-1'), ...(mode === 'duplicate' ? [call('canvas-2')] : []), textResponse('done'))
      }
      if (exec.name === 'phoenix_canvas') {
        if (result.isError) failures++
        else {
          receipts.push(hash(artifactData(result.meta)))
        }
      }
    })
    const send = () => { agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Build an isolated interactive fixture.' }] })) }
    send()
    await agent.whenIdle()
    if (mode === 'stale') { script.push(call('canvas-2'), textResponse('done')); send(); await agent.whenIdle() }
    if (mode === 'cross-session') {
      const other = ctx.agentLoop.create(SessionId('other-receipt-qa'), { provider: 'mock', model: 'mock' }, { cwd: dir })
      script.push(call('canvas-other'), textResponse('done'))
      other.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type:'text',text:'Separate synthetic request.' }] }))
      await other.whenIdle()
    }
    stop()
    fault?.mockRestore()
    expect(writeSuccess).toBe(true)
    expect(artifactHash).toBe(hash(html))
    expect(await readFile(join(dir,'fixture.html'),'utf8')).toBe(html)
    expect(writeText).toContain('Created file')
    if (mode === 'capture-failure' || mode === 'complete-failure' || mode === 'restored-during-write' || mode === 'ancestor-during-write') { expect(handle).toBe(''); expect(receipts).toEqual([]); return }
    expect(handle).toMatch(/^canvas:[a-f0-9-]{36}$/u)
    const accepted = mode === 'once' || mode === 'duplicate' || mode === 'unrelated' || mode === 'ancestor-unrelated' || mode === 'stream-happy'
    expect(receipts).toEqual(accepted ? [hash(html)] : [])
    const noFailures = mode === 'once' || mode === 'unrelated' || mode === 'ancestor-unrelated'
    expect(failures).toBe(noFailures ? 0 : mode === 'stream-repair' ? 3 : 1)
    if (mode === 'stream-happy' || mode === 'stream-repair') {
      const source = agent.session.events.find(event => event.type === 'tool/call' && event.data.callId === 'write-1')
      const valid = agent.session.events.find(event => event.type === 'tool/call' && event.data.callId === 'canvas-1')
      const denied = agent.session.events.find(event => event.type === 'tool/result' && event.data.message.source.callId === 'missing-title')
      expect(source).toBeDefined(); expect(valid).toBeDefined()
      expect((valid?.seq ?? 0) - (source?.seq ?? 0)).toBeGreaterThan(420)
      expect(agent.session.events.filter(event => event.type === 'assistant/chunk' && event.seq > (source?.seq ?? 0)
        && event.seq < (valid?.seq ?? 0)).length).toBeGreaterThan(420)
      if (mode === 'stream-repair') {
        expect(denied?.type === 'tool/result' ? artifactData(denied.data.meta) : undefined).toBe('')
        const block = denied?.type === 'tool/result' ? denied.data.message.content[0] : undefined
        expect(block?.type === 'tool-result' && block.isError).toBe(true)
      }
      expect(writeText).toContain('title')
    }
  } finally {
    vi.restoreAllMocks()
    await ctx.fiber.dispose()
    await unlink(join(dir, 'fixture.html')).catch(() => undefined)
    await rmdir(dir)
  }
})
