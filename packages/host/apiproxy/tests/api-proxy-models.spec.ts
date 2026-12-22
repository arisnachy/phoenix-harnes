/**
 * Web session model-directory and selection behavior: dynamic provider grouping,
 * provider-local catalog failures, logged-selection restoration without stale
 * catalog injection, advisory pass-through models, and the prompt-assembly
 * boundary for a running selection change.
 */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import AgentRegistry, {
  agentEvents,
  latestModelSelectionPreference,
  persistModelSelectionPreference,
  PHOENIX_CODEX_AUTO_MODEL,
  PHOENIX_CODEX_AUTO_PLANNER_MODEL,
  PHOENIX_CODEX_AUTO_WORKER_MODEL,
} from '@phoenix-ai/dsh-agent'
import type { Agent } from '@phoenix-ai/dsh-agent'
import AttachmentStore from '@phoenix-ai/dsh-attachment'
import LlmRuntime, { LlmAdapter, ReasoningEffortId } from '@phoenix-ai/dsh-llm'
import type {
  GenerateOptions, LlmCallConfig, LlmModelInfo, LlmModelReasoningInfo, LlmProviderInfo,
  LlmResolvedModelInfo, StreamChunk,
  UserMessage,
} from '@phoenix-ai/dsh-llm'
import SessionStore from '@phoenix-ai/dsh-session'
import type { SessionId } from '@phoenix-ai/dsh-session'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import UserQuestionService from '@phoenix-ai/dsh-user-questions'
import type { RpcRequest } from '@phoenix-ai/dsh-host-apiproxy/api/rpc'
import { RpcId } from '@phoenix-ai/dsh-host-apiproxy/api/rpc'
import { createApiProxy } from '../src/api-proxy.ts'

let nextRpc = 1
function request<P>(payload: P): RpcRequest<P> {
  return { rpcId: RpcId(`models-${String(nextRpc++)}`), payload }
}

class CatalogAdapter extends LlmAdapter {
  constructor(
    private readonly name: string,
    private readonly models: readonly LlmModelInfo[] | Error,
    private readonly reasoning?: LlmModelReasoningInfo,
    private readonly exactError?: Error,
  ) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.name }
  }

  override listModels(): Promise<readonly LlmModelInfo[]> {
    return this.models instanceof Error
      ? Promise.reject(this.models)
      : Promise.resolve(this.models)
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (this.exactError !== undefined) return Promise.reject(this.exactError)
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...this.reasoning === undefined ? {} : { reasoning: this.reasoning },
    })
  }

  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    // Catalog tests never enter provider streaming.
  }
}

const REASONING: LlmModelReasoningInfo = {
  efforts: [
    { id: ReasoningEffortId('off'), name: 'Off' },
    { id: ReasoningEffortId('high'), name: 'High' },
    { id: ReasoningEffortId('max'), name: 'Max' },
  ],
  defaultEffort: ReasoningEffortId('high'),
}

const CODEX_REASONING: LlmModelReasoningInfo = {
  efforts: [
    { id: ReasoningEffortId('low'), name: 'Low' },
    { id: ReasoningEffortId('medium'), name: 'Medium' },
    { id: ReasoningEffortId('high'), name: 'High' },
    { id: ReasoningEffortId('max'), name: 'Max' },
  ],
  defaultEffort: ReasoningEffortId('max'),
}

function registerCodex6(ctx: Context): void {
  ctx.llm.registerAdapter(['openai-codex'], new CatalogAdapter('OpenAI Codex', [
    { provider: 'openai-codex', id: PHOENIX_CODEX_AUTO_PLANNER_MODEL, name: 'GPT-6.1 Sol' },
    { provider: 'openai-codex', id: PHOENIX_CODEX_AUTO_WORKER_MODEL, name: 'GPT-6 Luna' },
  ], CODEX_REASONING))
}

async function harness(logged?: {
  provider: string
  model: string
  reasoningEffort?: ReasoningEffortId
}): Promise<{
  ctx: Context
  agent: Agent
  sessionId: SessionId
}> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, { persona: '' })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(AgentRegistry)
  ctx.llm.registerAdapter(['deepseek-official'], new CatalogAdapter('DeepSeek', [
    { provider: 'deepseek-official', id: 'deepseek-chat', name: 'DeepSeek Chat' },
    { provider: 'deepseek-official', id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: 'Reasoning model' },
  ], REASONING))
  ctx.llm.registerAdapter(['broken'], new CatalogAdapter('Broken Provider', new Error('catalog offline')))
  ctx.llm.registerAdapter(['metadata-broken'], new CatalogAdapter('Metadata Broken', [
    { provider: 'metadata-broken', id: 'listed', name: 'Listed' },
  ], undefined, new Error('reasoning metadata offline')))
  ctx.llm.registerAdapter(['empty'], new CatalogAdapter('Empty Provider', []))
  ctx.llm.registerAdapter(['duplicate'], new CatalogAdapter('Duplicate Provider', [
    { provider: 'duplicate', id: 'same', name: 'Same' },
    { provider: 'duplicate', id: 'same', name: 'Same Again' },
  ]))
  const session = ctx.sessions.create()
  if (logged !== undefined) {
    session.append('request/header', { header: { config: logged }, reason: 'initial' })
  }
  const agent = {
    id: session.id,
    session,
    status: 'running',
    ctx,
    inbox: { nextTurn: [], nextStep: [] },
    options: logged === undefined
      ? { provider: 'deepseek-official', model: 'deepseek-chat' }
      : {
        provider: logged.provider,
        model: logged.model,
        ...logged.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: logged.reasoningEffort },
      },
  } as unknown as Agent
  ctx.agents.register(agent)
  Object.defineProperty(ctx, 'agent', { value: agent })
  return { ctx, agent, sessionId: session.id }
}

function expectValue<T>(response: { result: { ok: true; value: T } | { ok: false } }): T {
  if (!response.result.ok) throw new Error('expected successful response')
  return response.result.value
}

function registerTextOnly(ctx: Context): void {
  ctx.llm.registerAdapter(['text-only'], new class extends CatalogAdapter {
    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'] })
    }
  }('Text Only', []))
}

describe('Web session model selection', () => {
  it('validates an ordered image batch before persisting any member', async () => {
    const { ctx, agent, sessionId } = await harness()
    const validateImage = vi.fn((_input: { data: Uint8Array }) => Promise.resolve())
    const saveImage = vi.fn((input: { data: Uint8Array; mediaType: 'image/png'; name?: string }) => Promise.resolve({
      attachmentId: `att-${String(input.data[0])}`,
      mediaType: input.mediaType,
      bytes: input.data.byteLength,
      width: 1,
      height: 1,
      ...input.name === undefined ? {} : { name: input.name },
    }))
    const attachments = {
      fileLimits: { maxFilesPerMessage: 2, maxMessageFileBytes: 4, maxFileBytes: 4 },
      imageLimits: {
        maxImageBytes: 4,
        maxImagesPerMessage: 2,
        maxMessageImageBytes: 4,
        maxImagePixels: 4,
        maxImageDimension: 2000,
        mediaTypes: ['image/png'],
      },
      validateImage,
      saveImage,
    }
    ctx.provide('attachments', Object.setPrototypeOf(attachments, AttachmentStore.prototype) as never)
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })

    const result = await api.sessions.prompt(request({
      sessionId,
      mode: 'queue' as const,
      content: [
        { type: 'image' as const, mediaType: 'image/png' as const, data: 'AQ==', name: 'first.png' },
        { type: 'text' as const, text: 'compare' },
        { type: 'image' as const, mediaType: 'image/png' as const, data: 'Ag==' },
      ],
    }))
    expect(result.result, JSON.stringify(result.result)).toMatchObject({ ok: true })
    expect(validateImage.mock.calls.map(([input]) => [...input.data])).toEqual([[1], [2]])
    expect(saveImage.mock.calls.map(([input]) => [...input.data])).toEqual([[1], [2]])
    expect((followup.mock.calls[0]?.[0] as UserMessage).content).toEqual([
      {
        type: 'image',
        attachment: {
          attachmentId: 'att-1', mediaType: 'image/png', bytes: 1, width: 1, height: 1, name: 'first.png',
        },
      },
      { type: 'text', text: 'compare' },
      { type: 'image', attachment: { attachmentId: 'att-2', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } },
    ])

    const denied = await api.sessions.prompt(request({
      sessionId,
      mode: 'queue' as const,
      content: Array.from({ length: 3 }, () => ({
        type: 'image' as const, mediaType: 'image/png' as const, data: 'AQ==',
      })),
    }))
    expect(denied.result).toMatchObject({
      ok: false,
      error: { code: 'attachment-error', details: { reason: 'TOO_MANY_IMAGES' } },
    })
    expect(saveImage).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('allows a text-only selection while durable or pending images remain available for later models', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerTextOnly(ctx)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })
    const image = {
      type: 'image' as const,
      attachment: { attachmentId: 'att-history', mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1 },
    }
    const imageEvent = agent.session.append('user/message', {
      id: 'image-message', role: 'user', source: { kind: 'user' }, content: [image],
    } as never, { surfaceOp: 'append' })
    expect(expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'text-only', model: 'plain',
    }))).selected).toEqual({ provider: 'text-only', model: 'plain' })

    agent.session.append('user/message', {
      id: 'summary', role: 'user', source: { kind: 'plugin', plugin: 'compact' },
      content: [{ type: 'text', text: 'image summarized' }],
    } as never, {
      surfaceOp: { op: 'replace', start: imageEvent.seq, end: imageEvent.seq },
      sourceEventSeqs: [imageEvent.seq],
    })
    ;(agent.inbox.nextTurn as UserMessage[]).push({
      id: 'pending-image', role: 'user', source: { kind: 'user' }, content: [image],
    } as never)
    expect(expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'text-only', model: 'plain',
    }))).selected).toEqual({ provider: 'text-only', model: 'plain' })
    await ctx.fiber.dispose()
  })

  it('authorizes attachment bytes only when the session event stream references the id', async () => {
    const { ctx, agent, sessionId } = await harness()
    const ref = {
      attachmentId: 'att-authorized', mediaType: 'image/png' as const, bytes: 2, width: 1, height: 1,
    }
    const readImage = vi.fn(() => Promise.resolve({ ref, data: Uint8Array.of(1, 2) }))
    ctx.provide('attachments', { readImage } as never)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })
    agent.session.append('agent/inbox/spliced', {
      target: 'next-turn',
      start: 0,
      inserted: [{
        id: 'queued-image', role: 'user', source: { kind: 'user' },
        content: [{ type: 'image', attachment: ref }],
      }],
    } as never)

    const allowed = await api.sessions.attachment(request({
      sessionId, attachmentId: 'att-authorized' as never,
    }))
    expect(allowed.result).toMatchObject({ ok: true, value: { attachment: ref, data: 'AQI=' } })
    const denied = await api.sessions.attachment(request({
      sessionId, attachmentId: 'att-other' as never,
    }))
    expect(denied.result).toMatchObject({
      ok: false,
      error: { code: 'attachment-error', details: { reason: 'ATTACHMENT_NOT_REFERENCED' } },
    })
    expect(readImage).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })
  it('groups successful providers and leaves an unlisted current selection out of the catalog', async () => {
    const { ctx, sessionId } = await harness({
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: ReasoningEffortId('max'),
    })
    const api = createApiProxy(ctx, { defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp' })

    const catalog = expectValue(await api.sessions.models(request({ sessionId })))
    expect(catalog.current).toEqual({
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: 'max',
    })
    expect(catalog.groups).toEqual([{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat', reasoning: REASONING },
        {
          id: 'deepseek-reasoner',
          name: 'DeepSeek Reasoner',
          description: 'Reasoning model',
          reasoning: REASONING,
        },
      ],
    }])
    expect(catalog.failures).toEqual([
      { id: 'broken', name: 'Broken Provider', message: 'catalog offline' },
      { id: 'metadata-broken', name: 'Metadata Broken', message: 'reasoning metadata offline' },
      {
        id: 'duplicate',
        name: 'Duplicate Provider',
        message: 'adapter returned invalid or duplicate model metadata for provider "duplicate"',
      },
    ])
    await ctx.fiber.dispose()
  })

  it('keeps healthy models selectable when another model of the same provider fails metadata resolution', async () => {
    const { ctx, sessionId } = await harness()
    ctx.llm.registerAdapter(['partial'], new class extends CatalogAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return model === 'stale' ? Promise.reject(new Error('stale model')) : super.resolveModel(provider, model)
      }
    }('Partial Provider', [
      { provider: 'partial', id: 'stale', name: 'Stale' },
      { provider: 'partial', id: 'healthy', name: 'Healthy' },
    ]))
    const api = createApiProxy(ctx, { defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp' })
    const catalog = expectValue(await api.sessions.models(request({ sessionId })))
    expect(catalog.groups.find(group => group.id === 'partial')?.models.map(model => model.id)).toEqual(['healthy'])
    expect(catalog.failures.find(failure => failure.id === 'partial')?.message).toContain('stale model')
    const selected = expectValue(await api.sessions.selectModel(request({ sessionId, provider: 'partial', model: 'healthy' })))
    expect(selected.selected).toMatchObject({ provider: 'partial', model: 'healthy' })
    await ctx.fiber.dispose()
  })

  it('adds Phoenix Auto to OpenAI Codex and selects it as a virtual Sol/Luna router', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerCodex6(ctx)
    const saved: unknown[] = []
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      saveDefaultModelSelection: (selection) => {
        saved.push(selection)
        return Promise.resolve()
      },
      cwd: '/tmp',
    })

    const catalog = expectValue(await api.sessions.models(request({ sessionId })))
    const codex = catalog.groups.find(group => group.id === 'openai-codex')
    expect(codex?.models[0]).toEqual({
      id: PHOENIX_CODEX_AUTO_MODEL,
      name: 'Fénix Eclipse',
      description: 'GPT-6.1 Sol plans · GPT-6 Luna Max executes · Sol rescues stalled work',
    })

    const selected = expectValue(await api.sessions.selectModel(request({
      sessionId,
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_MODEL,
    })))
    expect(selected.selected).toEqual({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_MODEL,
    })
    expect(agent.options).toEqual({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_WORKER_MODEL,
      reasoningEffort: ReasoningEffortId('max'),
    })
    expect(expectValue(await api.sessions.models(request({ sessionId }))).current).toEqual({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_MODEL,
    })
    expect(saved).toEqual([{
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_MODEL,
    }])

    const rejectedEffort = await api.sessions.selectModel(request({
      sessionId,
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_MODEL,
      reasoningEffort: 'high',
    }))
    expect(rejectedEffort.result).toMatchObject({
      ok: false,
      error: {
        code: 'model-unavailable',
        message: 'Phoenix Auto manages reasoning effort automatically',
      },
    })
    await ctx.fiber.dispose()
  })

  it('restores Phoenix Auto from the saved default in a fresh blank session', async () => {
    const { ctx, sessionId } = await harness()
    registerCodex6(ctx)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({
        provider: 'openai-codex',
        model: PHOENIX_CODEX_AUTO_MODEL,
      }),
      cwd: '/tmp',
    })

    expect(expectValue(await api.sessions.models(request({ sessionId }))).current).toEqual({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_MODEL,
    })
    expect(expectValue(await api.host.describe(request({})))).toMatchObject({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_MODEL,
    })
    await ctx.fiber.dispose()
  })

  it('retains the Orquesta preference after recording the real Sol planning route', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerCodex6(ctx)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }),
      cwd: '/tmp',
    })
    expectValue(await api.sessions.models(request({ sessionId })))
    await ctx.systemPrompt.assemble()
    const route = await agentEvents(ctx, agent).waterfall('agent/request', {
      turn: 1, step: 1, signal: new AbortController().signal,
    }, () => Promise.resolve({ provider: 'seed', model: 'seed' }))
    agent.session.append('request/header', { header: { config: route }, reason: 'initial' })
    expect(expectValue(await api.sessions.models(request({ sessionId }))).current)
      .toEqual({ provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL })
    await ctx.fiber.dispose()
  })

  it('restores the selected planner independently of the last serving worker route', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerCodex6(ctx)
    const defaults = { defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp' }
    const api = createApiProxy(ctx, defaults)
    expectValue(await api.sessions.selectModel(request({ sessionId, provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_PLANNER_MODEL, reasoningEffort: 'high' })))
    agent.session.append('request/header', { header: { config: { provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_WORKER_MODEL, reasoningEffort: ReasoningEffortId('max') } }, reason: 'initial' })
    const preference = agent.session.events.findLast(event => (event.type as string) === 'agent/model-selection')
    expect(preference).toBeDefined()
    const resumed = await harness({ provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_WORKER_MODEL, reasoningEffort: ReasoningEffortId('max') })
    if (preference?.type !== 'agent/model-selection') throw new Error('Selected planner was not recorded')
    resumed.agent.session.append('agent/model-selection', preference.data)
    const restored = createApiProxy(resumed.ctx, defaults)
    expect(expectValue(await restored.sessions.models(request({ sessionId: resumed.sessionId }))).current)
      .toEqual({ provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_PLANNER_MODEL, reasoningEffort: 'high' })
    await resumed.ctx.fiber.dispose()
    await ctx.fiber.dispose()
  })

  it('uses the selected Codex planner before handing execution to Luna Max', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerCodex6(ctx)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'seed', model: 'seed', reasoningEffort: ReasoningEffortId('max') }

    const selected = expectValue(await api.sessions.selectModel(request({
      sessionId,
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_PLANNER_MODEL,
      reasoningEffort: 'high',
    })))
    expect(selected.selected).toEqual({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_PLANNER_MODEL,
      reasoningEffort: 'high',
    })

    await ctx.systemPrompt.assemble()
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_PLANNER_MODEL,
      reasoningEffort: 'high',
    })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: PHOENIX_CODEX_AUTO_PLANNER_MODEL,
      reasoningEffort: 'high',
    })
    await ctx.fiber.dispose()
  })

  it('accepts an advisory-unlisted model, rejects an unavailable provider, and switches only after the next assembly', async () => {
    const { ctx, agent, sessionId } = await harness()
    const api = createApiProxy(ctx, { defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp' })
    const seed: LlmCallConfig = { provider: 'seed', model: 'seed', temperature: 0.2 }
    const signal = new AbortController().signal

    expect(expectValue(await api.sessions.models(request({ sessionId }))).current)
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect((await ctx.systemPrompt.assemble()).variables)
      .toMatchObject({ provider: 'deepseek-official', model: 'deepseek-chat' })

    const selected = expectValue(await api.sessions.selectModel(request({
      sessionId,
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: 'max',
    })))
    expect(selected.selected).toEqual({
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: 'max',
    })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 0, signal }, () => Promise.resolve(seed),
    )).resolves.toMatchObject({ provider: 'deepseek-official', model: 'deepseek-chat' })

    expect((await ctx.systemPrompt.assemble()).variables)
      .toMatchObject({ provider: 'deepseek-official', model: 'private-preview' })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toMatchObject({
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: 'max',
    })

    const unsupported = await api.sessions.selectModel(request({
      sessionId,
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: 'medium',
    }))
    expect(unsupported.result).toMatchObject({
      ok: false,
      error: {
        code: 'model-unavailable',
        message: 'provider "deepseek-official" model "private-preview" does not support reasoning effort "medium"',
      },
    })

    const rejected = await api.sessions.selectModel(request({
      sessionId,
      provider: 'missing',
      model: 'model',
    }))
    expect(rejected.result).toEqual({
      ok: false,
      error: {
        code: 'model-unavailable',
        message: 'no adapter registered for provider "missing"',
        details: { provider: 'missing', model: 'model' },
      },
    })
    expect(expectValue(await api.sessions.models(request({ sessionId }))).current)
      .toEqual({ provider: 'deepseek-official', model: 'private-preview', reasoningEffort: 'max' })
    await ctx.fiber.dispose()
  })

  it('opens a new blank session on the last persisted Web picker model', async () => {
    const { ctx, sessionId } = await harness()
    let runtime = { provider: 'deepseek-official', model: 'deepseek-chat' }
    let last = { provider: 'deepseek-official', model: 'deepseek-chat' }
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => runtime,
      defaultDisplayModelSelection: () => last,
      saveWebModelSelection: (selected, serving) => {
        last = { provider: selected.provider, model: selected.model }
        runtime = { provider: serving.provider, model: serving.model }
        return Promise.resolve()
      },
      cwd: '/tmp',
    })
    expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner',
    })))
    // A second blank session inherits the last explicit picker choice,
    // rather than the initial deployment default (which may be OpenRouter Free).
    const blank = ctx.sessions.create()
    const fresh = {
      id: blank.id, session: blank, ctx,
      options: { provider: runtime.provider, model: runtime.model },
      status: 'running', inbox: { nextTurn: [], nextStep: [] },
    } as unknown as Agent
    ctx.agents.register(fresh)
    expect(expectValue(await api.sessions.models(request({ sessionId: blank.id }))).current).toMatchObject({
      provider: 'deepseek-official', model: 'deepseek-reasoner',
    })
    await ctx.fiber.dispose()
  })

  it('reads the Agent default live for a session whose log names no selection', async () => {
    const { ctx, sessionId } = await harness()
    let stored = { provider: 'deepseek-official', model: 'deepseek-chat' }
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => stored,
      cwd: '/tmp',
    })

    expect(expectValue(await api.sessions.models(request({ sessionId }))).current)
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    // The default moving after the session exists still reaches it: New
    // Session reuses a blank session rather than minting another, so a seed
    // captured at creation would show the superseded model there.
    stored = { provider: 'deepseek-official', model: 'deepseek-reasoner' }
    expect(expectValue(await api.sessions.models(request({ sessionId }))).current)
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-reasoner' })
    expect(expectValue(await api.host.describe(request({}))))
      .toMatchObject({ provider: 'deepseek-official', model: 'deepseek-reasoner' })
    await ctx.fiber.dispose()
  })

  it('keeps a session on its logged selection when the Agent default differs', async () => {
    const { ctx, sessionId } = await harness({
      provider: 'deepseek-official',
      model: 'deepseek-chat',
    })
    let stored = { provider: 'deepseek-official', model: 'deepseek-chat' }
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => stored,
      cwd: '/tmp',
    })

    stored = { provider: 'duplicate', model: 'same' }
    expect(expectValue(await api.sessions.models(request({ sessionId }))).current)
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    await ctx.fiber.dispose()
  })

  it('synchronizes the live Agent route before delegation after a model switch', async () => {
    const { ctx, agent, sessionId } = await harness({
      provider: 'openai-codex',
      model: 'gpt-5.6-sol',
      reasoningEffort: ReasoningEffortId('high'),
    })
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'openai-codex', model: 'gpt-5.6-sol', reasoningEffort: ReasoningEffortId('high') }),
      cwd: '/tmp',
    })

    expect(agent.options).toMatchObject({ provider: 'openai-codex', model: 'gpt-5.6-sol' })
    expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'max',
    })))

    // Delegators inspect the live Agent route, not the prompt-selection ref.
    expect(agent.options).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: ReasoningEffortId('max'),
    })
    expect(expectValue(await api.sessions.models(request({ sessionId }))).current).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: ReasoningEffortId('max'),
    })
    await ctx.fiber.dispose()
  })

  it('deletes reasoningEffort from the live route when the selected model declares none', async () => {
    const { ctx, agent, sessionId } = await harness({
      provider: 'openai-codex',
      model: 'gpt-5.6-sol',
      reasoningEffort: ReasoningEffortId('high'),
    })
    registerTextOnly(ctx)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'openai-codex', model: 'gpt-5.6-sol' }),
      cwd: '/tmp',
    })

    // Start on an effort-carrying route, as the OpenAI root handoff does.
    expect(agent.options).toMatchObject({ reasoningEffort: ReasoningEffortId('high') })

    expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'text-only', model: 'plain',
    })))

    // A route that declares no effort must not leave the stale OpenAI effort on
    // the live Agent route; the delete branch is what satisfies
    // exactOptionalPropertyTypes.
    expect(agent.options).toEqual({ provider: 'text-only', model: 'plain' })
    expect('reasoningEffort' in agent.options).toBe(false)
    await ctx.fiber.dispose()
  })

  it('keeps a non-OpenAI root on its own provider across a switch, never Luna', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerTextOnly(ctx)
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })

    expect(agent.options).toMatchObject({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'text-only', model: 'plain',
    })))

    // Non-OpenAI roots inherit the selected route; the delegator must never
    // substitute the OpenAI/Luna family for a provider that is not OpenAI.
    expect(agent.options).toMatchObject({ provider: 'text-only', model: 'plain' })
    expect(agent.options.provider).not.toBe('openai-codex')
    await ctx.fiber.dispose()
  })

  it('waits for session preference durability before accepting a picker selection', async () => {
    const { ctx, agent, sessionId } = await harness()
    const entered = Promise.withResolvers<'flush'>()
    const release = Promise.withResolvers<undefined>()
    let durablePreference: unknown
    ctx.on('session/flush', async (session) => {
      expect(session).toBe(agent.session)
      entered.resolve('flush')
      await release.promise
      durablePreference = session.events.findLast(event => event.type === 'agent/model-selection')?.data
    })
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp',
    })
    const picking = api.sessions.selectModel(request({ sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' }))
    try {
      expect(await Promise.race([entered.promise, picking.then(() => 'response')])).toBe('flush')
      expect(durablePreference).toBeUndefined()
      expect(expectValue(await api.sessions.models(request({ sessionId }))).current).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
      release.resolve(undefined)
      expectValue(await picking)
      expect(durablePreference).toEqual({ selection: { provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' }, source: 'explicit' })
    } finally {
      release.resolve(undefined)
      await picking
      await ctx.fiber.dispose()
    }
  })

  it.each([undefined, 'default', 'explicit'] as const)('restores the previous %s preference when picker durability fails', async (source) => {
    const { ctx, agent, sessionId } = await harness()
    const previousOptions = { ...agent.options }
    if (source !== undefined) persistModelSelectionPreference(agent.session, { provider: 'deepseek-official', model: 'deepseek-chat' }, source)
    ctx.on('session/flush', () => { throw new Error('session preference disk failure') })
    const saved: unknown[] = []
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      saveDefaultModelSelection: async (selection) => { saved.push(selection) }, cwd: '/tmp',
    })
    try {
      const response = await api.sessions.selectModel(request({ sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' }))
      expect(response.result.ok).toBe(false)
      if (response.result.ok) throw new Error('An unpersisted selection must not be accepted')
      expect(response.result.error.code).toBe('internal')
      expect(response.result.error.message).toContain('session preference disk failure')
      expect(expectValue(await api.sessions.models(request({ sessionId }))).current).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
      expect(agent.options).toEqual(previousOptions)
      expect(latestModelSelectionPreference(agent.session)?.source).toBe(source ?? 'default')
      expect(response.result.error.message).toContain('durable storage is uncertain')
      expect(saved).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('durably restores the prior explicit preference after a transient selection write failure', async () => {
    const { ctx, agent, sessionId } = await harness()
    const previous = { provider: 'deepseek-official', model: 'deepseek-chat' }
    persistModelSelectionPreference(agent.session, previous, 'explicit')
    let writes = 0
    let restored: unknown
    ctx.on('session/flush', (session) => {
      if (++writes === 1) throw new Error('temporary preference write failure')
      restored = latestModelSelectionPreference(session)
    })
    const api = createApiProxy(ctx, { defaultModelSelection: () => previous, cwd: '/tmp' })
    try {
      const response = await api.sessions.selectModel(request({ sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' }))
      expect(response.result.ok).toBe(false)
      if (response.result.ok) throw new Error('A reverted selection must not be accepted')
      expect(response.result.error.code).toBe('internal')
      expect(response.result.error.message).toContain('previous route was restored')
      expect(restored).toEqual({ selection: previous, source: 'explicit' })
      expect(expectValue(await api.sessions.models(request({ sessionId }))).current).toEqual(previous)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects Codex Fast tier when a non-Codex provider is selected', async () => {
    const { ctx, sessionId } = await harness()
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })
    try {
      const response = await api.sessions.selectModel(request({
        sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner', serviceTier: 'fast',
      }))
      expect(response.result.ok).toBe(false)
      if (response.result.ok) throw new Error('Fast must never cross a non-Codex adapter')
      expect(response.result.error.message).toContain('Only OpenAI Codex')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('saves an accepted selection as the default and survives a storage failure', async () => {
    const { ctx, sessionId } = await harness()
    const saved: unknown[] = []
    let reject = false
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      saveDefaultModelSelection: (selection) => {
        saved.push(selection)
        return reject ? Promise.reject(new Error('read-only document')) : Promise.resolve()
      },
      cwd: '/tmp',
    })

    expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max',
    })))
    expect(saved).toEqual([
      { provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' },
    ])

    // A refused selection never becomes anyone's default.
    await api.sessions.selectModel(request({ sessionId, provider: 'missing', model: 'model' }))
    expect(saved).toHaveLength(1)

    // Storage failing is not the selection failing: the switch already applies
    // to this session, so the call still succeeds.
    reject = true
    const stillAccepted = expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'deepseek-chat',
    })))
    expect(stillAccepted.selected).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' })
    expect(expectValue(await api.sessions.models(request({ sessionId }))).current)
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' })
    await ctx.fiber.dispose()
  })

  it('refuses a prompt no adapter can route, and reports it on the directory', async () => {
    const { ctx, sessionId } = await harness()
    const api = createApiProxy(ctx, {
      defaultModelSelection: () => ({ provider: 'deleted-gateway', model: 'deleted-model' }),
      cwd: '/tmp',
    })

    // The client disabling its input is an affordance; this method stays
    // callable, so the refusal has to live here.
    const refused = await api.sessions.prompt(request({
      sessionId, mode: 'queue' as const, content: [{ type: 'text' as const, text: 'hi' }],
    }))
    expect(refused.result).toMatchObject({
      ok: false,
      error: { code: 'model-unavailable', details: { provider: 'deleted-gateway', model: 'deleted-model' } },
    })
    expect(expectValue(await api.sessions.models(request({ sessionId }))).routable).toBe(false)

    // An advisory-unlisted model on a live route is NOT this: the route
    // serves it, so the prompt goes through and nothing blocks.
    expectValue(await api.sessions.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'unlisted-but-served',
    })))
    const catalog = expectValue(await api.sessions.models(request({ sessionId })))
    expect(catalog.routable).toBe(true)
    expect(catalog.groups.flatMap(group => group.models.map(model => model.id)))
      .not.toContain('unlisted-but-served')
    await ctx.fiber.dispose()
  })

  it('serves a session and its catalog when the stored default names a route that is gone', async () => {
    const { ctx, sessionId } = await harness()
    const api = createApiProxy(ctx, {
      // What a Models-page removal leaves behind: the settings document still
      // names the route the user last picked, and nothing serves it.
      defaultModelSelection: () => ({ provider: 'deleted-gateway', model: 'deleted-model' }),
      cwd: '/tmp',
    })

    const catalog = expectValue(await api.sessions.models(request({ sessionId })))
    // Passed through rather than repaired: matching no group is precisely what
    // makes the composer seat prompt for a selection instead of naming a model
    // the deployment cannot reach.
    expect(catalog.current).toEqual({ provider: 'deleted-gateway', model: 'deleted-model' })
    expect(catalog.groups.flatMap(group => group.models.map(model => `${group.id}/${model.id}`)))
      .not.toContain('deleted-gateway/deleted-model')
    await ctx.fiber.dispose()
  })
})

it('authorizes only preview attachments actually referenced by the owning session', async () => {
  const { ctx,agent,sessionId }=await harness()
  const image={ attachmentId:'preview-image',mediaType:'image/png',bytes:2,width:1,height:1 }
  const clip={ attachmentId:'preview-video',mediaType:'video/mp4',bytes:2,name:'toma-1.mp4' }
  const denied={ ...image,attachmentId:'unowned-image' }
  const readImage=vi.fn(async()=>({ ref:image,data:Uint8Array.of(1,2) }))
  const readFile=vi.fn(async()=>({ ref:clip,data:Uint8Array.of(3,4) }))
  ctx.provide('attachments',{ readImage,readFile } as never)
  const api=createApiProxy(ctx,{ defaultModelSelection:()=>({ provider:'deepseek-official',model:'deepseek-chat' }),cwd:'/tmp' })
  agent.session.append('tool/media-preview',{ callId:'owned',previewId:'ref',kind:'reference',ordinal:0,total:2,
    content:{ type:'image',attachment:image } } as never)
  agent.session.append('tool/media-preview',{ callId:'owned',previewId:'take',kind:'candidate',clipId:'clip',ordinal:1,total:2,
    content:{ type:'file',attachment:clip } } as never)
  agent.session.append('tool/media-preview',{ callId:'owned',previewId:'bad',kind:'assembly',ordinal:2,total:2,
    content:{ type:'image',attachment:denied } } as never)
  const read=(id:string)=>api.sessions.attachment(request({ sessionId,attachmentId:id as never }))
  expect((await read('preview-image')).result).toMatchObject({ ok:true,value:{ attachment:image,data:'AQI=' } })
  expect((await read('preview-video')).result).toMatchObject({ ok:true,value:{ attachment:clip,data:'AwQ=' } })
  expect((await read('unowned-image')).result).toMatchObject({ ok:false,error:{ details:{ reason:'ATTACHMENT_NOT_REFERENCED' } } })
  expect((await read('unknown')).result).toMatchObject({ ok:false,error:{ details:{ reason:'ATTACHMENT_NOT_REFERENCED' } } })
  const other=ctx.sessions.create()
  expect((await api.sessions.attachment(request({ sessionId:other.id,attachmentId:'preview-image' as never }))).result)
    .toMatchObject({ ok:false,error:{ details:{ reason:'ATTACHMENT_NOT_REFERENCED' } } })
  expect((await api.sessions.attachment(request({ sessionId:other.id,attachmentId:'preview-video' as never }))).result)
    .toMatchObject({ ok:false,error:{ details:{ reason:'ATTACHMENT_NOT_REFERENCED' } } })
  expect(readImage).toHaveBeenCalledOnce()
  expect(readFile).toHaveBeenCalledOnce()
  await ctx.fiber.dispose()
})
