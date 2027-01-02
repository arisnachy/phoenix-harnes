/** Actual native write/AgentLoop fixture; model decisions are a scripted provider, Canvas target is not the production tool. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture, type ToolExecutionToken } from '@phoenix-ai/dsh-tools'
import LocalFileSystem from '@phoenix-ai/dsh-fs-local'
import * as FsPolicy from '@phoenix-ai/dsh-fs-observation-policy'
import * as ToolFs from '@phoenix-ai/dsh-tool-fs'
import { resolveCanvasHtmlSource, type CanvasNativeWriteProof } from '../../tools/src/canvas-html-receipt.ts'
import { MockAdapter, textResponse, toolCallResponse } from './mock-adapter.ts'

const html = '<!doctype html><main>Prueba de integridad</main><script>void 0</script><!--' + 'x'.repeat(14845) + '-->'
const sha = (raw: string): string => createHash('sha256').update(raw, 'utf8').digest('hex')
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined

interface CapturedWrite {
  readonly sourceToken: ToolExecutionToken
  readonly sourceCallId: string
  readonly callSeq: number
  readonly turn: number
  readonly artifactId: string
  readonly bytes: number
  readonly sha256: string
}

it.each(['same-turn', 'revoked', 'stale'] as const)('binds actual native write to a short dummy Canvas receipt: %s', async (mode) => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-receipt-native-'))
  const ctx = new Context()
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
    const script = [toolCallResponse('native-write', 'write', { file_path: 'pendulum.html', content: html, create_only: true })]
    ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
    const agent = ctx.agentLoop.create(SessionId('canvas-receipt-qa'), { provider: 'mock', model: 'mock' }, { cwd: dir })
    let captured: CapturedWrite | undefined
    let accepted: ReturnType<typeof resolveCanvasHtmlSource> | undefined
    let denied = false
    let attempts = 0
    let active = true
    const shortArguments = () => {
      if (!captured) throw Error('missing registry-owned write evidence')
      return { source_call_id: captured.sourceCallId, artifact_id: captured.artifactId, purpose: 'mini-app' }
    }
    // Actual registry final-result observer. Host must retain this trusted identity; replay metadata alone cannot create it.
    const stop = ctx.on('tools/result', (exec, result) => {
      if (exec.agent !== agent || exec.name !== 'write' || result.isError || exec.rootCallId !== exec.callId
        || exec.parent !== undefined || exec.signal.aborted || typeof exec.token !== 'symbol') return
      const artifact = record(record(result.meta)?.artifact)
      if (typeof artifact?.id !== 'string' || artifact.mime !== 'text/html' || typeof artifact.data !== 'string') return
      const event = agent.session.events.findLast(item => item.type === 'tool/call' && item.data.callId === exec.callId)
      if (event?.type !== 'tool/call') return
      captured = Object.freeze({ sourceToken: exec.token, sourceCallId: String(exec.callId), callSeq: event.seq,
        turn: event.data.turn, artifactId: artifact.id, bytes: Buffer.byteLength(artifact.data, 'utf8'), sha256: sha(artifact.data) })
      if (mode === 'revoked') active = false
      if (mode === 'stale') script.push(textResponse('file fixture created'))
      else script.push(toolCallResponse('short-canvas', 'phoenix_canvas', shortArguments()), textResponse('done'))
    })
    ctx.tools.register(defineContentToolFixture({ name: 'phoenix_canvas', description: 'Receipt validation only, no actual Canvas or execution',
      parameters: { source_call_id: { type: 'string' }, artifact_id: { type: 'string' }, purpose: { type: 'string' } }, execute: (args, exec) => {
        attempts++
        if (!captured) throw Error('missing source token')
        const receipt = agent.session.events.findLast(item => item.type === 'tool/result'
          && item.data.message.source.kind === 'tool' && item.data.message.source.callId === captured?.sourceCallId)
        const target = agent.session.events.findLast(item => item.type === 'tool/call' && item.data.callId === exec.callId)
        if (receipt?.type !== 'tool/result' || target?.type !== 'tool/call') throw Error('missing actual causal events')
        const proof: CanvasNativeWriteProof = Object.freeze({ nativeWrite: true, sourceAborted: false,
          sessionId: String(agent.session.id), agentId: String(agent.id), turn: captured.turn,
          sourceCallSeq: captured.callSeq, resultSeq: receipt.seq, sourceCallId: captured.sourceCallId, artifactId: captured.artifactId,
          sourceToken: captured.sourceToken, bytes: captured.bytes, resultSha256: captured.sha256 })
        try {
          accepted = resolveCanvasHtmlSource(args, () => ({ sessionId: String(agent.session.id), agentId: String(agent.id),
            turn: target.data.turn, firstLiveSeq: agent.session.firstLiveSeq, active: active && ctx.agents.get(agent.id) === agent
              && ctx.sessions.get(agent.id) === agent.session && exec.agent === agent, aborted: exec.signal.aborted,
            destinationCallId: String(exec.callId), destinationToken: exec.token, destinationSeq: target.seq,
            proof, events: agent.session.events, visibleSeqs: agent.session.surface.nodes }))
        } catch { denied = true }
        return Promise.resolve([{ type: 'text', text: denied ? 'fixture denied' : 'fixture accepted' }])
      } }))
    const send = (text: string) => { agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })) }
    send('Create a synthetic HTML fixture and prepare an isolated receipt.')
    await agent.whenIdle()
    if (mode === 'stale') {
      script.push(toolCallResponse('short-canvas', 'phoenix_canvas', shortArguments()), textResponse('done'))
      send('Another synthetic turn, without a current native write.')
      await agent.whenIdle()
    }
    stop()
    expect(captured?.bytes).toBe(14923)
    expect(captured?.sha256).toBe(sha(html))
    expect(attempts).toBe(1)
    const nativeResult = agent.session.events.find(item => item.type === 'tool/result' && item.data.message.source.kind === 'tool'
      && item.data.message.source.callId === 'native-write')
    expect(nativeResult?.type === 'tool/result' ? nativeResult.sourceEventSeqs : undefined).toEqual([captured?.callSeq])
    // Independent fixture readback only; receipt resolver has no filesystem dependency or read path.
    expect(await readFile(join(dir, 'pendulum.html'), 'utf8')).toBe(html)
    expect(await readdir(dir)).toEqual(['pendulum.html'])
    if (mode === 'same-turn') expect(accepted).toMatchObject({ kind: 'receipt', html, sha256: sha(html), bytes: 14923, authorityGranted: false, effectsExecuted: 0 })
    else { expect(denied).toBe(true); expect(accepted).toBeUndefined() }
  } finally {
    await ctx.fiber.dispose()
    await unlink(join(dir, 'pendulum.html')).catch(() => undefined)
    await rmdir(dir)
  }
})
