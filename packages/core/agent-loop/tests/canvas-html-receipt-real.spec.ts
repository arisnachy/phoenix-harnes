import { createHash } from 'node:crypto'
import { mkdtemp, unlink, rmdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { CanvasReceiptAuthority } from '../../tools/src/canvas-receipt-authority.ts'
import { transferQualityReminders } from '../../tools/src/native-quality-context.ts'
import { Context } from '@phoenix-ai/cordis'
import { bindScopeParent, createScope, type Scope } from '@phoenix-ai/dsh-scope'
import AgentRegistry from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage, deepFreeze, type StreamChunk } from '@phoenix-ai/dsh-llm'
import SessionStore, { SessionId, type SessionEvent, type UserMessage } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import LocalFileSystem from '@phoenix-ai/dsh-fs-local'
import * as FsPolicy from '@phoenix-ai/dsh-fs-observation-policy'
import * as ToolFs from '@phoenix-ai/dsh-tool-fs'
import * as QualityPolicy from '../../../guard/quality-policy/src/index.ts'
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

/** Test-only private seam inspection: no GC timing and no public inspection API. */
function retainedCustody(authority: CanvasReceiptAuthority, finalKey?: UserMessage, queuedKey?: UserMessage) {
  const final: unknown = Reflect.get(authority, 'finalQuality')
  const queued: unknown = Reflect.get(authority, 'queuedQuality')
  const active: unknown = Reflect.get(authority, 'activeQuality')
  if (!(final instanceof WeakMap) || !(queued instanceof WeakMap)) {
    throw Error('missing bounded private quality custody registry')
  }
  // Inspect shapes/identities only. Never read the saved HTML or depend on GC.
  let finalFields = active instanceof Set ? 0 : -1
  for (const entry of active instanceof Set ? active as Set<unknown> : []) {
    if (!(entry instanceof WeakRef)) throw Error('quality custody registry must be weak')
    const receipt: unknown = entry.deref()
    if (receipt === undefined || typeof receipt !== 'object' || receipt === null) continue
    const quality: unknown = Reflect.get(receipt, 'quality')
    if (quality !== null && typeof quality === 'object'
      && (Object.hasOwn(quality, 'finalResult') || Object.hasOwn(quality, 'finalMessage'))) finalFields++
  }
  return {
    final: finalKey !== undefined && final.has(finalKey),
    queued: queuedKey !== undefined && queued.has(queuedKey),
    active: active instanceof Set ? active.size : -1,
    finalFields,
  }
}
it.each(['once', 'duplicate', 'stale', 'forged', 'revoked', 'cross-session', 'both', 'wrong-purpose',
  'restored-write', 'restored-canvas', 'restored-global', 'restored-during-write', 'unrelated', 'capture-failure', 'complete-failure',
  'ancestor-restored', 'ancestor-during-write', 'ancestor-unrelated', 'ancestor-rebound', 'stream-happy', 'stream-repair',
  'quality-native', 'quality-native-duplicate', 'quality-post-tool-clone', 'quality-prestep-clone', 'quality-prestep-duplicate', 'quality-prestep-dropped',
  'quality-post-tool-mutated', 'quality-fake-splice', 'quality-extra-plugin', 'quality-unproven-snapshot', 'quality-revoke-after-message', 'quality-cancel-after-claim',
  'quality-cross-turn', 'quality-cross-session'] as const)('native Canvas receipt: %s', async (mode) => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-real-receipt-'))
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    const qualityMode = mode.startsWith('quality-')
    // Isolate the fixed quality notice from unrelated dynamic context; the explicit
    // unproven-snapshot case uses the real SystemPrompt provider/projection path.
    await ctx.plugin(SystemPrompt, qualityMode ? { includeRuntimeContext: mode === 'quality-unproven-snapshot' } : {})
    await ctx.plugin(ToolRuntime)
    expect('captureNativeCanvasWrite' in ctx.tools).toBe(false)
    expect('consumeNativeCanvasWrite' in ctx.tools).toBe(false)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(LocalFileSystem, { cwd: dir })
    await ctx.plugin(FsPolicy)
    await ctx.plugin(ToolFs)
    let postCloneCount = 0
    if (mode === 'quality-post-tool-clone' || mode === 'quality-post-tool-mutated') ctx.on('tools/post-execute', async (exec, result, next) => {
      const decision = await next()
      if (exec.name !== 'write' || decision.additionalContexts === undefined) return decision
      return { ...decision, additionalContexts: decision.additionalContexts.map((message) => {
        if (message.source.kind !== 'plugin' || message.source.plugin !== 'quality-policy') return message
        postCloneCount++
        if (mode === 'quality-post-tool-mutated') {
          // Simulate a hostile in-process attempted clone transfer: shallow frozen
          // envelope, then alter nested prose after the exact-copy moment.
          const copy = Object.freeze({ ...message, content: structuredClone(message.content) })
          transferQualityReminders({ ...result, additionalContexts: [message] }, { ...result, additionalContexts: [copy] })
          copy.content[0] = { type: 'text', text: 'Tampered synthetic instruction; never a native quality reminder.' }
          return copy
        }
        // Exact same data/ID, different object, not the native mint.
        return structuredClone(message)
      }) }
    })
    // maxStopNudges=0 is a pre-existing fixture setting; the real post-mutation
    // verification reminder still runs. We isolate it, not suppress production policy.
    if (qualityMode) await ctx.plugin(QualityPolicy, { maxStopNudges: 0 })
    let contribution = 'Synthetic initial aggregate: normal.'
    if (mode === 'quality-unproven-snapshot') ctx.systemPrompt.context({
      name: 'hardness:reality-context', order: 1, text: () => contribution,
    })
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
    const custodyOwners = new Set<CanvasReceiptAuthority>()
    let finalQualityKey: UserMessage | undefined
    let queuedQualityKey: UserMessage | undefined
    let queuedAfterClaim: ReturnType<typeof retainedCustody> | undefined
    let revokedCustody: ReturnType<typeof retainedCustody> | undefined
    let settledCustody: ReturnType<typeof retainedCustody> | undefined
    if (qualityMode) {
      const original: unknown = Object.getOwnPropertyDescriptor(CanvasReceiptAuthority.prototype, 'bindQuality')?.value
      if (typeof original !== 'function') throw Error('missing quality binding seam')
      vi.spyOn(CanvasReceiptAuthority.prototype, 'bindQuality').mockImplementation(function (this: CanvasReceiptAuthority, ...args) {
        Reflect.apply(original, this, args)
        custodyOwners.add(this)
        finalQualityKey = args[1].additionalContexts?.find(message =>
          message.source.kind === 'plugin' && message.source.plugin === 'quality-policy')
      })
      ctx.on('session/event', (session, event) => {
        if (session !== agent.session || event.type !== 'agent/inbox/spliced' || event.data.target !== 'next-step') return
        queuedQualityKey ??= event.data.inserted.find(message =>
          message.source.kind === 'plugin' && message.source.plugin === 'quality-policy')
      })
      ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
        const owner = [...custodyOwners][0]
        if (subject === agent && queuedQualityKey !== undefined && custodyOwners.size === 1 && owner !== undefined) {
          queuedAfterClaim ??= retainedCustody(owner, finalQualityKey, queuedQualityKey)
        }
        return next()
      })
    }    let fakeSpliceAttempts = 0
    let fakeSpliceAccepted = false
    if (mode === 'quality-fake-splice') {
      const actual: unknown = Object.getOwnPropertyDescriptor(CanvasReceiptAuthority.prototype, 'qualityInbox')?.value
      if (typeof actual !== 'function') throw Error('missing native quality custody seam')
      vi.spyOn(CanvasReceiptAuthority.prototype, 'qualityInbox').mockImplementation(function (this: CanvasReceiptAuthority, ...args) {
        const witness = Reflect.apply(actual, this, args) as ReturnType<CanvasReceiptAuthority['qualityInbox']>
        if (witness === undefined) return undefined
        return (accepted) => {
          fakeSpliceAttempts++
          // Same data/sequence/index, deeply frozen, but never the actual
          // immutable Session event accepted by the real Inbox.
          const forged = deepFreeze(structuredClone(accepted))
          fakeSpliceAccepted = witness(forged)
          return fakeSpliceAccepted || witness(accepted)
        }
      })
    }    let preStepChanges = 0
    let revokedAfterMessage = false
    if (mode === 'quality-prestep-clone' || mode === 'quality-prestep-duplicate' || mode === 'quality-prestep-dropped' || mode === 'quality-cancel-after-claim') {
      ctx.on('agent/pre-step', async ({ agent: subject }, next) => {
        const decision = await next()
        if (subject !== agent || decision.kind !== 'enter') return decision
        const reminder = decision.messages.find(message =>
          message.source.kind === 'plugin' && message.source.plugin === 'quality-policy')
        if (reminder === undefined) return decision
        preStepChanges++
        if (mode === 'quality-cancel-after-claim') {
          agent.cancel({ kind: 'user' })
          return decision
        }
        if (mode === 'quality-prestep-dropped') {
          return { ...decision, messages: decision.messages.filter(message => message !== reminder) }
        }        if (mode === 'quality-prestep-duplicate') {
          return { ...decision, messages: [...decision.messages, reminder] }
        }
        return { ...decision, messages: decision.messages.map(message =>
          message === reminder ? structuredClone(message) : message) }
      })
    }
    if (mode === 'quality-revoke-after-message') ctx.on('session/event', (session, event) => {
      if (session !== agent.session || event.type !== 'user/message' || event.data.source.kind !== 'plugin'
        || event.data.source.plugin !== 'quality-policy') return
      revokedAfterMessage = true
      // The actual event is committed, then source permission is revoked/restored
      // before the model's next exact Canvas invocation.
      standing.ctx.tools.restrict({ deny: ['write'] })()
      const owner = [...custodyOwners][0]
      if (custodyOwners.size === 1 && owner !== undefined) revokedCustody = retainedCustody(owner, finalQualityKey, queuedQualityKey)
    })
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
        if (mode === 'quality-extra-plugin') agent.inject(createUserMessage({
          source: { kind: 'plugin', plugin: 'quality-policy', form: 'notice', summary: 'verification invalidated by mutation' },
          content: [{ type: 'text', text: 'Synthetic untrusted extra instruction; same source label is not provenance.' }],
        }))
        if (mode === 'quality-unproven-snapshot') contribution = 'Synthetic changed, unreviewed runtime contribution.'
        if (mode === 'revoked') agent.ctx.tools.restrict({ deny: ['write'] })
        if (mode === 'restored-write') agent.ctx.tools.restrict({ deny: ['write'] })()
        if (mode === 'restored-canvas') agent.ctx.tools.restrict({ deny: ['phoenix_canvas'] })()
        if (mode === 'restored-global') { unregisterCanvas(); ctx.tools.register(canvas) }
        if (mode === 'ancestor-restored') standing.ctx.tools.restrict({ deny: ['write'] })()
        if (mode === 'ancestor-unrelated') standing.ctx.tools.restrict({ deny: ['read'] })()
        if (mode === 'ancestor-rebound') binding.rebind(replacement)
        if (mode === 'unrelated') agent.ctx.tools.restrict({ deny: ['read'] })()
        if (mode === 'capture-failure' || mode === 'complete-failure' || mode === 'restored-during-write' || mode === 'ancestor-during-write') { script.push(textResponse('write committed')); return }
        if (mode === 'stream-happy' || mode === 'stream-repair' || mode === 'quality-native') {
          const response = toolCallResponse(mode !== 'stream-repair' ? 'canvas-1' : 'missing-title', 'phoenix_canvas', {
            ...(mode !== 'stream-repair' ? { title: 'Fixture', continueAfterDisplay: true } : {}), purpose: 'mini-app', receipt_id: handle,
          }, 'x'.repeat(460))
          script.push(response.flatMap<StreamChunk>(chunk => chunk.type === 'text-delta'
            ? Array.from(chunk.text, text => ({ ...chunk, text })) : [chunk]),
          ...(mode === 'stream-repair' ? [call('canvas-1')] : []), ...(mode === 'quality-native' ? [] : [call('canvas-2')]), textResponse('done'))
        } else if (mode === 'stale' || mode === 'cross-session' || mode === 'quality-cross-turn' || mode === 'quality-cross-session') script.push(textResponse('written'))
        else script.push(call('canvas-1'), ...(mode === 'duplicate' || mode === 'quality-native-duplicate' ? [call('canvas-2')] : []), textResponse('done'))
      }
      if (exec.name === 'phoenix_canvas') {
        const owner = [...custodyOwners][0]
        if (custodyOwners.size === 1 && owner !== undefined) settledCustody = retainedCustody(owner, finalQualityKey, queuedQualityKey)
        if (result.isError) failures++
        else {
          receipts.push(hash(artifactData(result.meta)))
        }
      }
    })
    const send = () => { agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Build an isolated interactive fixture.' }] })) }
    send()
    await agent.whenIdle()
    if (mode === 'stale' || mode === 'quality-cross-turn') { script.push(call('canvas-2'), textResponse('done')); send(); await agent.whenIdle() }
    if (mode === 'cross-session' || mode === 'quality-cross-session') {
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
    if (qualityMode) {
      const source = agent.session.events.find((event): event is SessionEvent<'tool/result'> =>
        event.type === 'tool/result' && event.data.message.source.callId === 'write-1')
      const notices = agent.session.events.filter((event): event is SessionEvent<'user/message'> => event.type === 'user/message'
        && event.seq > (source?.seq ?? Number.MAX_SAFE_INTEGER)
        && event.data.source.kind === 'plugin' && event.data.source.plugin === 'quality-policy')
      const sourceCall = agent.session.events.find(event => event.type === 'tool/call' && event.data.callId === 'write-1')
      expect(sourceCall).toBeDefined()
      expect(source?.sourceEventSeqs).toEqual([sourceCall?.seq])
      expect(source?.data.message.content[0].isError).toBe(false)
      expect(hash(artifactData(source?.data.meta))).toBe(hash(html))
      expect(custodyOwners.size).toBe(1)
      expect(finalQualityKey).toBeDefined()
      const custodyAuthority = [...custodyOwners][0]
      if (custodyAuthority === undefined) throw Error('missing native receipt authority fixture')
      if (mode === 'quality-prestep-dropped') expect(receipts).toEqual([])
      if (mode === 'quality-revoke-after-message') expect(revokedCustody?.queued).toBe(false)
      const afterIdle = retainedCustody(custodyAuthority, finalQualityKey, queuedQualityKey)
      // On the prior implementation this exact log-retained key survives clear.
      // Assert that concrete leak separately from the new registry statistics.
      expect(afterIdle.queued).toBe(false)
      expect(afterIdle.final).toBe(false)
      expect(afterIdle).toEqual({ final: false, queued: false, active: 0, finalFields: 0 })
      if (mode === 'quality-native' || mode === 'quality-native-duplicate'
        || mode === 'quality-prestep-clone' || mode === 'quality-prestep-duplicate'
        || mode === 'quality-prestep-dropped' || mode === 'quality-cancel-after-claim') {
        // The actual source result has already committed: no detached full result
        // (and therefore no separately retained HTML) remains on final custody.
        expect(queuedAfterClaim).toEqual({ final: false, queued: true, active: 1, finalFields: 0 })
      }
      if (mode === 'quality-revoke-after-message') {
        expect(revokedCustody).toEqual({ final: false, queued: false, active: 0, finalFields: 0 })
      }
      if (mode === 'quality-native' || mode === 'quality-prestep-clone' || mode === 'quality-prestep-dropped') {
        expect(settledCustody).toEqual({ final: false, queued: false, active: 0, finalFields: 0 })
      }
      // Cancel while the exact claimed object has not yet become user/message.
      if (mode === 'quality-cancel-after-claim') {
        expect(preStepChanges).toBe(1)
        expect(receipts).toEqual([])
        expect(agent.session.events.some(event => event.type === 'tool/call' && event.data.name === 'phoenix_canvas')).toBe(false)
        return
      }
      expect(notices.length).toBe(mode === 'quality-prestep-dropped' ? 0 : mode === 'quality-prestep-duplicate' || mode === 'quality-extra-plugin' ? 2 : 1)
      if (mode !== 'quality-prestep-dropped') expect(notices.some(event => event.data.content.some(block => block.type === 'text'
        && block.text.includes(mode === 'quality-post-tool-mutated' ? 'Tampered synthetic instruction' : 'Fresh verification evidence is now stale because the artifact changed.')))).toBe(true)
      if (mode === 'quality-post-tool-clone' || mode === 'quality-post-tool-mutated') expect(postCloneCount).toBe(1)
      if (mode === 'quality-fake-splice') { expect(fakeSpliceAttempts).toBe(1); expect(fakeSpliceAccepted).toBe(false) }
      if (mode === 'quality-prestep-clone' || mode === 'quality-prestep-duplicate' || mode === 'quality-prestep-dropped') expect(preStepChanges).toBe(1)
      if (mode === 'quality-revoke-after-message') expect(revokedAfterMessage).toBe(true)
      if (mode === 'quality-unproven-snapshot') expect(agent.session.events.some(event => event.type === 'user/message'
        && event.seq > (source?.seq ?? Number.MAX_SAFE_INTEGER) && event.data.source.kind === 'plugin'
        && event.data.source.plugin === '@phoenix-ai/dsh-system-prompt')).toBe(true)
      if (mode === 'quality-native') {
        const target = agent.session.events.find(event => event.type === 'tool/call' && event.data.callId === 'canvas-1')
        expect(target).toBeDefined()
        expect(agent.session.events.filter(event => event.type === 'assistant/chunk' && event.seq > (source?.seq ?? 0)
          && event.seq < (target?.seq ?? 0)).length).toBeGreaterThan(420)
        expect(notices.every(event => event.seq < (target?.seq ?? 0))).toBe(true)
        expect(agent.session.events.filter(event => event.type === 'user/message' && event.seq > (source?.seq ?? 0)
          && event.seq < (target?.seq ?? 0))).toEqual(notices)
        expect(target?.type === 'tool/call' && target.data.turn).toBe(source?.data.turn)
      }
    }
    const accepted = mode === 'once' || mode === 'duplicate' || mode === 'unrelated' || mode === 'ancestor-unrelated'
      || mode === 'stream-happy' || mode === 'quality-native' || mode === 'quality-native-duplicate'
    expect(receipts).toEqual(accepted ? [hash(html)] : [])
    const noFailures = mode === 'once' || mode === 'unrelated' || mode === 'ancestor-unrelated' || mode === 'quality-native'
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
