import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import { AttachmentId, AttachmentStore, ImageVariantId } from '@phoenix-ai/dsh-attachment'
import type {
  ImageAttachmentLimits,
  ImageAttachmentRef,
  ImageRequestPolicy,
  RequestImageAttachment,
  SaveImageAttachment,
  StoredImageAttachment,
} from '@phoenix-ai/dsh-attachment'
import LlmRuntime, { createUserMessage, CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, localOfferedTools, markAgentLoopRequest, ReasoningEffortId, userAgent } from '@phoenix-ai/dsh-llm'
import * as LlmPiAi from '@phoenix-ai/dsh-llm-pi-ai'
import { PiAiAdapter } from '@phoenix-ai/dsh-llm-pi-ai'
import { channel } from 'node:diagnostics_channel'
import { observeLocalProgress, type PiAiAdapterOptions } from '../src/adapter.ts'
import { idleWatchdog, MAX_TIMER_DELAY_MS } from '@phoenix-ai/dsh-timeout'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import {
  DEFAULT_CODEX_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  resolveProfiles,
} from '../src/config.ts'
import { CodexLiveCatalog, isForeignCodexModel } from '../src/codex-live-catalog.ts'
import { memoryAuth } from './auth-double.ts'
import { assemble } from './assemble.ts'
import { BUILTIN_PROVIDER_IDS } from './builtin-provider-fixture.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

it('renews only the matching local call while processing, and aborts a real stall', async () => {
  vi.useFakeTimers()
  try {
    using guard = idleWatchdog(undefined, 540_000, 'LLM_STREAM_IDLE_TIMEOUT')
    using progress = observeLocalProgress(true, () => { guard.pulse() })
    const bus = channel('phoenix.local.inference.progress')
    const pending = guard.next({ next: () => new Promise<IteratorResult<never>>((resolve) => {
      guard.signal.addEventListener('abort', () => { resolve({ done: true, value: undefined }) }, { once: true })
    }) })
    for (let i = 0; i < 24; i++) {
      await vi.advanceTimersByTimeAsync(500_000)
      bus.publish(progress.id)
      expect(guard.signal.aborted).toBe(false)
    }
    await vi.advanceTimersByTimeAsync(539_999)
    bus.publish('unrelated')
    await vi.advanceTimersByTimeAsync(1)
    expect(guard.signal.aborted).toBe(true)
    await pending
  } finally { vi.useRealTimers() }
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await closeMockServers()
})

const IMAGE_REF: ImageAttachmentRef = {
  attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`),
  mediaType: 'image/png',
  bytes: 1,
  width: 1,
  height: 1,
}

async function harness(baseURL: string, overrides: Record<string, unknown> = {}): Promise<Context> {
  vi.stubEnv('PI_TEST_KEY', 'test-key')
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, {
    providers: { deepseek: { apiKeyEnv: 'PI_TEST_KEY', baseURL, ...overrides } },
  })
  return ctx
}

/** Direct adapter over the real profile resolver, with a fixed key per call. */
function adapterOf(
  providers: Record<string, LlmPiAi.PiAiProviderProfile>,
  apiKey: string | undefined = 'test-key',
): PiAiAdapter {
  return new PiAiAdapter({
    profiles: () => resolveProfiles(providers),
    resolveApiKey: () => Promise.resolve(apiKey),
    auth: memoryAuth(),
  })
}

beforeEach(() => {
  // Configuration carries only the reference; these mounts resolve it from
  // the environment, which is the whole credential plane without a seam.
  vi.stubEnv('PI_TEST_KEY', 'test-key')
})

describe('PiAiAdapter provider routing', () => {
  it('does not reject a cloud request solely because its estimated input exceeds the catalog budget', async () => {
    const server = await mockServer([{ events: textEvents }])
    const adapter = adapterOf({ deepseek: {
      api: 'openai-completions', baseURL: server.url,
      models: [{ id: 'deepseek-v4-flash', contextWindow: 200_000, maxTokens: 4096 }],
    } })
    const current = createUserMessage({ content: [{ type: 'text', text: 'router status' }], source: { kind: 'user' } })
    const chunks = []
    for await (const chunk of adapter.stream({
      provider: 'deepseek', model: 'deepseek-v4-flash',
      system: 'x'.repeat(858_708), messages: [current],
    })) chunks.push(chunk)
    expect(server.paths).toEqual(['/chat/completions'])
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'block-end', block: { type: 'text', text: 'hello' } }))
  })

  it('rejects oversized instructions without discarding tools and retains reply room on a fitting local turn', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    let selection: { selectedModelId: string; contextWindow: number; maxTokens: number; outputPlanningTokens?: number; supportsImages?: boolean } = { selectedModelId: 'qwen-2b', contextWindow: 4_096, maxTokens: 768 }
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({
        'phoenix-local': {
          api: 'openai-completions',
          baseURL: server.url,
          headers: { Authorization: 'Bearer phoenix-local' },
          compat: { maxTokensField: 'max_tokens', supportsStore: false },
          models: [{ id: 'phoenix-local', contextWindow: 4_096, maxTokens: 256 }],
        },
      }),
      resolveApiKey: () => Promise.resolve(undefined),
      resolveLocalModel: () => Promise.resolve(selection),
      auth: memoryAuth(),
    })
    ctx.llm.registerAdapter(['phoenix-local'], adapter)

    const prepared = await adapter.prepareCall('phoenix-local', 'phoenix-local')
    expect(prepared.model).toMatchObject({ context: { contextWindow: 4_096 }, defaultMaxTokens: 768 })

    const latest = createUserMessage({
      content: [{ type: 'text', text: 'hola local' }],
      source: { kind: 'user' },
    })
    const loopRequest = markAgentLoopRequest({
      provider: 'phoenix-local',
      model: 'phoenix-local',
      // Approximate the full harness to exercise the bounded text projection.
      system: 'Phoenix tools and instructions '.repeat(6_000),
      tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object' } }],
      messages: [latest],
    })
    expect([...localOfferedTools(loopRequest) ?? []]).toEqual(['lookup'])
    const chunks = []
    for await (const chunk of ctx.llm.stream(loopRequest)) chunks.push(chunk)

    expect(chunks).toContainEqual(expect.objectContaining({
      type: 'finish', reason: expect.objectContaining({
        kind: 'error', failure: expect.objectContaining({ code: CONTEXT_WINDOW_EXCEEDED_CODE }) as unknown,
      }) as unknown,
    }))
    expect(server.paths).toEqual([])
    expect([...localOfferedTools(loopRequest) ?? []]).toEqual(['lookup'])

    const fitting = markAgentLoopRequest({
      ...loopRequest,
      system: 'Phoenix tools and instructions. Use authorized lookup when needed.',
    })
    const fittingChunks = []
    for await (const chunk of ctx.llm.stream(fitting)) fittingChunks.push(chunk)
    expect(fittingChunks).toContainEqual(expect.objectContaining({
      type: 'block-end', block: { type: 'text', text: 'hello' },
    }))
    expect(fittingChunks).toContainEqual(expect.objectContaining({ type: 'finish', reason: { kind: 'stop' } }))
    expect(server.paths).toEqual(['/chat/completions'])
    expect(server.headers[0]?.['x-phoenix-local-model-id']).toBe('qwen-2b')
    const request = server.requests[0] as { max_tokens?: unknown; messages?: unknown }
    expect(request.max_tokens).toBe(768)
    expect(JSON.stringify(request.messages)).toContain('hola local')
    expect(JSON.stringify(request.messages)).toContain('Phoenix tools and instructions')
    expect(request).toHaveProperty('tools', [expect.objectContaining({
      type: 'function', function: expect.objectContaining({ name: 'lookup' }) as unknown,
    })])
    expect([...localOfferedTools(fitting) ?? []]).toEqual(['lookup'])

    selection = { selectedModelId: 'ollama:bonsai-2:4b', contextWindow: 49_152, maxTokens: 49_151, outputPlanningTokens: 2048, supportsImages: true }
    const adaptive = await adapter.prepareCall('phoenix-local', 'phoenix-local')
    expect(adaptive.model.defaultMaxTokens).toBeUndefined()
    expect(adaptive.model.inputModalities).toContain('image')
    expect((await adapter.listModels('phoenix-local'))[0]?.inputModalities).toContain('image')
    selection = { selectedModelId: 'gemma-4-e2b', contextWindow: 131_072, maxTokens: 2_048 }
    await expect(adapter.resolveModel('phoenix-local', 'phoenix-local')).resolves.toMatchObject({
      context: { contextWindow: 131_072 },
      defaultMaxTokens: 2_048,
    })
  }, 20_000)

  it('delegates automatic local admission to the native Host without imposing the estimated minimum or shortening the request', async () => {
    const server = await mockServer([{ events: textEvents }])
    const initial = { selectedModelId: 'ollama:bonsai-2:4b', contextWindow: 36864, maxTokens: 36863,
      outputPlanningTokens: 2048, residentContextWindow: 8192, recoveryContextWindow: 131072, promptTokensPerChar: 1 }
    const negotiate = vi.fn(async () => initial)
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url,
        headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 36864, maxTokens: 2048 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: negotiate, auth: memoryAuth(),
    })
    const system = 'Preserve every authored policy. '.repeat(2200)
    const current = createUserMessage({ content: [{ type: 'text', text: '¿Cuál es tu objetivo?' }], source: { kind: 'user' } })
    const request = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local',
      system, messages: [current], tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }],
    })
    const chunks = []
    for await (const chunk of adapter.stream(request)) chunks.push(chunk)
    expect(negotiate).not.toHaveBeenCalled()
    expect(server.paths).toEqual(['/chat/completions'])
    expect(server.headers[0]?.['x-phoenix-local-adaptive-output']).toBe('1')
    expect(server.headers[0]?.['x-phoenix-local-required-context']).toBeUndefined()
    expect(JSON.stringify(server.requests[0])).toContain(system)
    expect(JSON.stringify(server.requests[0])).toContain('tool_search')
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'finish', reason: { kind: 'stop' } }))
  }, 20_000)

  it('negotiates a larger local window before emitting a context failure and retains discovery tools', async () => {
    const server = await mockServer([{ events: textEvents }])
    const initial = { selectedModelId: 'qwen-2b', contextWindow: 4096, maxTokens: 512 }
    const negotiate = vi.fn(async () => ({ ...initial, contextWindow: 32768, maxTokens: 2048 }))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url,
        headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 4096, maxTokens: 256 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: negotiate, auth: memoryAuth(),
    })
    const current = createUserMessage({ content: [{ type: 'text', text: 'qu puedes hacer' }], source: { kind: 'user' } })
    const request = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local',
      system: 'Preserve the authorized agent policy. '.repeat(450),
      messages: [current], tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }],
    })
    const chunks = []
    for await (const chunk of adapter.stream(request)) chunks.push(chunk)
    expect(negotiate).toHaveBeenCalledTimes(1)
    expect(server.paths).toEqual(['/chat/completions'])
    expect(server.headers[0]?.['x-phoenix-local-model-id']).toBe('qwen-2b')
    expect(JSON.stringify(server.requests[0])).toContain('tool_search')
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'block-end', block: { type: 'text', text: 'hello' } }))
  }, 20_000)

  it('negotiates requests above 64K when no native recovery ceiling has been reported', async () => {
    const server = await mockServer([{ events: textEvents }])
    const initial = { selectedModelId: 'ollama:unknown-native', contextWindow: 4096, maxTokens: 512 }
    const negotiate = vi.fn<NonNullable<PiAiAdapterOptions['negotiateLocalContext']>>(async () => ({ ...initial, contextWindow: 262144, maxTokens: 2048 }))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url,
        headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 4096, maxTokens: 256 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: negotiate, auth: memoryAuth(),
    })
    const system = 'Preserve the complete authorized agent policy. '.repeat(6500)
    const current = createUserMessage({ content: [{ type: 'text', text: 'Hola' }], source: { kind: 'user' } })
    const request = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local', system, messages: [current] })
    const chunks = []
    for await (const chunk of adapter.stream(request)) chunks.push(chunk)
    expect(negotiate).toHaveBeenCalledTimes(1)
    expect(negotiate.mock.calls[0]?.[2]).toBeGreaterThan(65_536)
    expect(JSON.stringify(server.requests[0])).toContain(system)
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'block-end', block: { type: 'text', text: 'hello' } }))
  }, 20_000)

  it('negotiates for observations without a discovery route', async () => {
    const server = await mockServer([{ events: textEvents }])
    const initial = { selectedModelId: 'qwen-2b', contextWindow: 4096, maxTokens: 512 }
    const negotiate = vi.fn(async () => ({ ...initial, contextWindow: 32768, maxTokens: 2048 }))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url,
        headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 4096, maxTokens: 256 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: negotiate, auth: memoryAuth(),
    })
    const current = createUserMessage({ content: [{ type: 'text', text: 'Read current facts' }], source: { kind: 'user' } })
    const evidence = 'Verified observation. '.repeat(1000)
    const observation = createUserMessage({
      content: [{ type: 'text', text: evidence }],
      source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot',
        sections: [{ name: 'private:request-evidence', text: evidence }] } as never,
    })
    const options = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local',
      system: 'Use actual evidence.', messages: [current, observation],
      tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }],
    })
    for await (const _chunk of adapter.stream(options)) { /* consume wire response */ }
    expect(negotiate).toHaveBeenCalledTimes(1)
    expect(negotiate.mock.calls).toHaveLength(1)
    expect(JSON.stringify(server.requests[0])).toContain(evidence)
  }, 20_000)

  it('reports blocked intact local admission instead of silently shortening observations', async () => {
    const server = await mockServer([{ events: textEvents }])
    const initial = { selectedModelId: 'qwen-2b', contextWindow: 4096, maxTokens: 512, residentContextWindow: 4096,
      recoveryContextWindow: 32768 }
    const negotiate = vi.fn(async () => ({ ...initial, contextNegotiation: {
      status: 'blocked' as const, reason: 'context-recovery-admission', requested: 12288, freeRamBytes: 4294967296,
    } }))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url,
        headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 4096, maxTokens: 512 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: negotiate, auth: memoryAuth(),
    })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    const current = createUserMessage({ content: [{ type: 'text', text: 'hola' }], source: { kind: 'user' } })
    const evidence = 'Verified observation. '.repeat(1000)
    const observation = createUserMessage({
      content: [{ type: 'text', text: evidence }],
      source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot',
        sections: [{ name: 'private:request-evidence', text: evidence }] } as never,
    })
    const options = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local',
      system: 'Keep the complete authored instructions.', messages: [current, observation],
      tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }],
    })
    const chunks = []
    for await (const chunk of ctx.llm.stream(options)) chunks.push(chunk)
    expect(negotiate).toHaveBeenCalledOnce()
    expect(server.paths).toEqual([])
    expect(chunks).toContainEqual(expect.objectContaining({
      type: 'finish', reason: expect.objectContaining({
        kind: 'error', failure: expect.objectContaining({ code: CONTEXT_WINDOW_EXCEEDED_CODE }) as unknown,
      }) as unknown,
    }))
    expect(options.messages).toEqual([current, observation])
  }, 20_000)

  it('does not reject a fitting local turn when a larger synthetic working floor is unavailable', async () => {
    const server = await mockServer([{ events: textEvents }])
    const initial = { selectedModelId: 'qwen-9b', contextWindow: 4096, maxTokens: 512,
      recoveryContextWindow: 262144, minimumWorkingContext: 12288 }
    const negotiate = vi.fn(async () => ({ ...initial, contextNegotiation: {
      status: 'blocked' as const, reason: 'context-recovery-admission', requested: 4096, freeRamBytes: 7287525376,
    } }))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url,
        headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 4096, maxTokens: 512 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: negotiate, auth: memoryAuth(),
    })
    const current = createUserMessage({ content: [{ type: 'text', text: '¿Qué día es hoy?' }], source: { kind: 'user' } })
    const system = 'Use current runtime evidence and preserve authorization.'
    const request = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local',
      system, messages: [current], tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }],
    })
    const chunks = []
    for await (const chunk of adapter.stream(request)) chunks.push(chunk)
    expect(negotiate).toHaveBeenCalledOnce()
    expect(negotiate).toHaveBeenCalledWith(expect.anything(), 'qwen-9b', 4096, undefined)
    expect(server.paths).toEqual(['/chat/completions'])
    expect(JSON.stringify(server.requests[0])).toContain(system)
    expect(JSON.stringify(server.requests[0])).toContain('tool_search')
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'finish', reason: { kind: 'stop' } }))
  }, 20_000)

  it('skips synchronous context negotiation for intact local turns below the preferred floor', async () => {
    const server = await mockServer([{ events: textEvents }, { events: textEvents }])
    const initial = { selectedModelId: 'qwen-9b', contextWindow: 4096, maxTokens: 512, residentContextWindow: 4096,
      recoveryContextWindow: 262144, minimumWorkingContext: 12288 }
    const negotiate = vi.fn(async () => ({ ...initial, contextNegotiation: {
      status: 'blocked' as const, reason: 'context-recovery-admission', requested: 4096, freeRamBytes: 7287525376,
    } }))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url,
        headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 4096, maxTokens: 512 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: negotiate, auth: memoryAuth(),
    })
    const current = createUserMessage({ content: [{ type: 'text', text: '¿Qué día es hoy?' }], source: { kind: 'user' } })
    const system = 'Use current runtime evidence and preserve authorization.'
    const request = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local',
      system, messages: [current], tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }],
    })
    const chunks = []
    for await (const chunk of adapter.stream(request)) chunks.push(chunk)
    for await (const chunk of adapter.stream(request)) chunks.push(chunk)
    expect(negotiate).not.toHaveBeenCalled()
    expect(server.paths).toEqual(['/chat/completions', '/chat/completions'])
    for (const wire of server.requests) {
      expect(JSON.stringify(wire)).toContain(system)
      expect(JSON.stringify(wire)).toContain('tool_search')
    }
    expect(server.requests[0]).toEqual(server.requests[1])
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'finish', reason: { kind: 'stop' } }))
  }, 20_000)

  it('distinguishes actual cold-load memory pressure from context overflow', async () => {
    const server = await mockServer([{ events: textEvents }])
    const initial = { selectedModelId: 'qwen-9b', contextWindow: 4096, maxTokens: 512,
      recoveryContextWindow: 262144 }
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ 'phoenix-local': {
        api: 'openai-completions', baseURL: server.url, headers: { Authorization: 'Bearer phoenix-local' },
        compat: { maxTokensField: 'max_tokens', supportsStore: false },
        models: [{ id: 'phoenix-local', contextWindow: 4096, maxTokens: 512 }],
      } }),
      resolveApiKey: () => Promise.resolve(undefined), resolveLocalModel: async () => initial,
      negotiateLocalContext: async () => ({ ...initial, contextNegotiation: {
        status: 'blocked', reason: 'context-recovery-memory-pressure', requested: 8192, freeRamBytes: 6783184896,
      } }), auth: memoryAuth(),
    })
    const current = createUserMessage({ content: [{ type: 'text', text: 'hola' }], source: { kind: 'user' } })
    const request = markAgentLoopRequest({ provider: 'phoenix-local', model: 'phoenix-local',
      system: 'Preserve policy. '.repeat(700), messages: [current] })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['phoenix-local'], adapter)
    const chunks = []
    for await (const chunk of ctx.llm.stream(request)) chunks.push(chunk)
    expect(server.paths).toEqual([])
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'finish', reason: expect.objectContaining({
      kind: 'error', failure: expect.objectContaining({ code: 'LOCAL_MEMORY_PRESSURE' }) as unknown,
    }) as unknown }))
  }, 20_000)

  it('refreshes and filters the advertised catalog without removing dispatchable models', async () => {
    let providers: Record<string, LlmPiAi.PiAiProviderProfile> = { deepseek: {} }
    const refreshModels = vi.fn(async (provider: string): Promise<readonly string[]> => {
      expect(provider).toBe('deepseek')
      providers = {
        deepseek: {
          models: [
            { id: 'deepseek-v4-flash' },
            { id: 'phoenix-retired-but-dispatchable' },
          ],
        },
      }
      return ['ghost-not-dispatchable', 'deepseek-v4-flash']
    })
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve('test-key'),
      auth: memoryAuth(),
      refreshModels,
    })

    await expect(adapter.listModels('deepseek')).resolves.toEqual([
      expect.objectContaining({ provider: 'deepseek', id: 'deepseek-v4-flash' }),
    ])
    await expect(adapter.resolveModel('deepseek', 'phoenix-retired-but-dispatchable'))
      .resolves.toMatchObject({ provider: 'deepseek', id: 'phoenix-retired-but-dispatchable' })
    expect(refreshModels).toHaveBeenCalledTimes(1)
  })

  it('excludes foreign Ollama families from the Codex account catalog and preserves future native IDs', async () => {
    const foreign = ['qwen3.8:27b', 'glm-5.3-flash:cloud', 'kimi-k3.1-pro:cloud', 'deepseek-v4.1-flash:cloud', 'gemma4:12b', 'ollama:bonsai-2:4b']
    for (const id of foreign) expect(isForeignCodexModel(id)).toBe(true)
    for (const id of ['gpt-6.2-sol', 'o3', 'codex-new-model', 'future-model']) expect(isForeignCodexModel(id)).toBe(false)
    const catalog = new CodexLiveCatalog({
      transport: { list: async () => [...foreign, 'gpt-6.2-sol'].map(id => ({ id })) },
      installedModelIds: () => [],
    })
    await expect(catalog.refresh('openai-codex', {})).resolves.toEqual(['gpt-6.2-sol'])
  })

  it('sends all account-visible Codex models to the actual chat adapter despite legacy pins', async () => {
    const catalog = new CodexLiveCatalog({
      transport: { list: async () => [
        { id: 'gpt-6-astra', name: 'GPT-6 Astra' },
        { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra',
          reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' } },
        { id: 'gpt-6-luna', name: 'GPT-6 Luna' },
      ] },
      installedModelIds: () => [],
    })
    const profile = { models: [{ id: 'gpt-6-astra', name: 'Existing custom label' }] }
    const providers = { 'openai-codex': profile }
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles(catalog.overlayProviders(providers)),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth(),
      refreshModels: (provider, force) => catalog.refresh(provider, profile, force),
    })
    const listed = await adapter.listModels('openai-codex')
    expect(listed.map(model => model.id)).toEqual([
      'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-luna',
    ])
    expect(listed[1]?.name).toBe('GPT-6.1 Terra')
    await expect(adapter.resolveModel('openai-codex', 'gpt-6.1-terra'))
      .resolves.toMatchObject({ provider: 'openai-codex', id: 'gpt-6.1-terra' })
    expect(profile.models).toEqual([{ id: 'gpt-6-astra', name: 'Existing custom label' }])
  })

  it('forces one refresh when an exact model is absent from the current snapshot', async () => {
    let providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      deepseek: { models: [{ id: 'deepseek-v4-flash' }] },
    }
    const refreshModels = vi.fn(async (_provider: string, force?: boolean): Promise<readonly string[]> => {
      expect(force).toBe(true)
      providers = {
        deepseek: {
          models: [
            { id: 'deepseek-v4-flash' },
            { id: 'phoenix-live-new-model' },
          ],
        },
      }
      return ['deepseek-v4-flash', 'phoenix-live-new-model']
    })
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve('test-key'),
      auth: memoryAuth(),
      refreshModels,
    })

    await expect(adapter.resolveModel('deepseek', 'phoenix-live-new-model'))
      .resolves.toMatchObject({ provider: 'deepseek', id: 'phoenix-live-new-model' })
    expect(refreshModels).toHaveBeenCalledWith('deepseek', true)
  })

  it('resolves a catalog model dynamically and uses a private endpoint', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness(server.url)
    const result = await assemble(ctx, {
      model: 'deepseek-v4-flash',
      messages: [createUserMessage({
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'plugin', plugin: 'test' },
      })],
    })
    expect(result.message.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(result.finish).toEqual({ kind: 'stop' })
    expect(result.usage).toEqual({ inputTokens: 3, outputTokens: 1 })
    expect(server.paths).toEqual(['/chat/completions'])
  })

  it('keeps prepared model metadata and dispatch on one profile snapshot', async () => {
    const first = await mockServer([{ events: textEvents }])
    const second = await mockServer([])
    let providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      deepseek: { apiKeyEnv: 'PI_TEST_KEY', baseURL: first.url },
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['deepseek'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve('test-key'),
      auth: memoryAuth(),
    }))

    const prepared = await ctx.llm.prepareCall({ provider: 'deepseek', model: 'deepseek-v4-flash' })
    providers = { deepseek: { apiKeyEnv: 'PI_TEST_KEY', baseURL: second.url } }
    const chunks: unknown[] = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)

    expect(chunks.length).toBeGreaterThan(0)
    expect(first.requests).toHaveLength(1)
    expect(second.requests).toHaveLength(0)
  })

  it('merges profile headers with Harness attribution winning', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness(server.url, {
      headers: { 'x-company': 'private', 'User-Agent': 'wrong' },
    })
    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(server.headers[0]?.['x-company']).toBe('private')
    expect(server.headers[0]?.['user-agent']).toBe(userAgent())
  })

  it('forwards common stream options and profile reasoning', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness(server.url, {
      reasoning: 'max',
      cacheRetention: 'none',
      transport: 'sse',
      timeoutMs: 5000,
      websocketConnectTimeoutMs: 3000,
      streamIdleTimeoutMs: 10_000,
      thinkingBudgets: { high: 2048 },
    })
    await assemble(ctx, {
      model: 'deepseek-v4-flash',
      messages: [],
      temperature: 0.2,
      maxTokens: 77,
      sessionId: 'session-for-pi' as never,
    })
    expect(server.requests[0]).toMatchObject({
      model: 'deepseek-v4-flash',
      temperature: 0.2,
      max_completion_tokens: 77,
      thinking: { type: 'enabled' },
      reasoning_effort: 'max',
    })
  })

  it('treats a length stop below the intended output budget as recoverable context pressure', async () => {
    const events = [
      '{"choices":[{"delta":{"role":"assistant","content":""},"index":0,"finish_reason":null}]}',
      '{"choices":[{"delta":{"content":"hi"},"index":0,"finish_reason":null}]}',
      '{"choices":[{"delta":{},"index":0,"finish_reason":"length"}],"usage":{"prompt_tokens":1000,"completion_tokens":2}}',
      '[DONE]',
    ]
    const server = await mockServer([{ events }])
    const ctx = await harness(server.url)

    const result = await assemble(ctx, {
      model: 'deepseek-v4-flash',
      messages: [],
      maxTokens: 77,
    })

    expect(result.finish).toMatchObject({
      kind: 'error',
      failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE },
    })
  })

  it('keeps a length stop at the intended output budget as a true max-token finish', async () => {
    const events = [
      '{"choices":[{"delta":{"role":"assistant","content":""},"index":0,"finish_reason":null}]}',
      '{"choices":[{"delta":{"content":"hi"},"index":0,"finish_reason":null}]}',
      '{"choices":[{"delta":{},"index":0,"finish_reason":"length"}],"usage":{"prompt_tokens":1000,"completion_tokens":2}}',
      '[DONE]',
    ]
    const server = await mockServer([{ events }])
    const ctx = await harness(server.url)

    const result = await assemble(ctx, {
      model: 'deepseek-v4-flash',
      messages: [],
      maxTokens: 2,
    })

    expect(result.finish).toEqual({ kind: 'max-tokens' })
  })

  it('uses a dynamic request effort and reports unsupported efforts before network I/O', async () => {
    const server = await mockServer([{ events: textEvents }, { events: textEvents }])
    const ctx = await harness(server.url, { reasoning: 'max' })

    await assemble(ctx, {
      model: 'deepseek-v4-flash',
      reasoningEffort: ReasoningEffortId('high'),
      messages: [],
    })
    expect(server.requests[0]).toMatchObject({ reasoning_effort: 'high' })

    await assemble(ctx, {
      model: 'deepseek-v4-flash',
      reasoningEffort: ReasoningEffortId('off'),
      messages: [],
    })
    expect(server.requests[1]).toMatchObject({ thinking: { type: 'disabled' } })
    expect(server.requests[1]).not.toHaveProperty('reasoning_effort')

    const unsupported = await assemble(ctx, {
      model: 'deepseek-v4-flash',
      reasoningEffort: ReasoningEffortId('xhigh'),
      messages: [],
    })
    expect(unsupported.finish).toMatchObject({
      kind: 'error',
      failure: { code: 'UNSUPPORTED_REASONING_EFFORT' },
    })
    expect(server.requests).toHaveLength(2)
  })

  it('preserves omitted profile options when constructing the adapter directly', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['deepseek'], adapterOf({
      deepseek: { apiKeyEnv: 'PI_TEST_KEY', baseURL: server.url },
    }))

    const result = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })

    expect(result.message.content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('names a route by its displayName, and by its own key once the profiles drop it', () => {
    const adapter = adapterOf({ 'acme-gateway': {
      displayName: 'Acme Gateway',
      api: 'openai-completions',
      baseURL: 'https://acme.test/v1',
      models: [{ id: 'acme-large' }],
    } })
    expect(adapter.providerInfo('acme-gateway')).toEqual({ id: 'acme-gateway', name: 'Acme Gateway' })

    // The registry and the profiles can disagree for a moment: a refused
    // registration swap leaves the previous routes serving while resolution
    // has already moved on, so a selector may ask about a route the current
    // profiles no longer describe. It gets the key rather than nothing.
    expect(adapter.providerInfo('departed')).toEqual({ id: 'departed', name: 'departed' })
  })

  it('reports unsupported stop sequences rather than silently ignoring them', async () => {
    const server = await mockServer([])
    const ctx = await harness(server.url)
    const result = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [], stop: ['END'] })
    expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'UNSUPPORTED_OPTION' } })
    expect(server.requests).toEqual([])
  })

  it('reports unknown catalog models before network I/O', async () => {
    const server = await mockServer([])
    const ctx = await harness(server.url)
    const result = await assemble(ctx, { model: 'not-in-the-catalog', messages: [] })
    expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN_MODEL' } })
    expect(server.requests).toEqual([])
  })

  it('uses the catalog API implementation, including OpenAI Responses', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'expected mock failure' } }) }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: { openai: { apiKeyEnv: 'PI_TEST_KEY', baseURL: `${server.url}/v1` } },
    })
    const result = await assemble(ctx, { provider: 'openai', model: 'gpt-4.1', messages: [] })
    expect(result.finish.kind).toBe('error')
    expect(server.paths).toEqual(['/v1/responses'])
  })

  it('resolves an attachment service mounted after the adapter when dispatching an image', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'expected mock failure' } }) }])
    const attachmentId = AttachmentId(`sha256:${'a'.repeat(64)}`)
    const ref: ImageAttachmentRef = {
      attachmentId,
      mediaType: 'image/png',
      bytes: 1,
      width: 1,
      height: 1,
    }
    const readImage = vi.fn((_ref: ImageAttachmentRef): Promise<StoredImageAttachment> =>
      Promise.resolve({ ref, data: Uint8Array.of(1) }))
    const readImageRequest = vi.fn((
      value: ImageAttachmentRef,
      _policy: ImageRequestPolicy,
      _signal?: AbortSignal,
    ): Promise<RequestImageAttachment> => (
      Promise.resolve({
        variantId: ImageVariantId(`sha256:${'b'.repeat(64)}`),
        attachment: value,
        data: Uint8Array.of(1),
        mediaType: value.mediaType,
        bytes: 1,
        width: value.width,
        height: value.height,
        depth: 'uchar',
        space: 'srgb',
        hasAlpha: true,
      })
    ))

    class LateAttachmentStore extends AttachmentStore {
      readonly imageLimits: ImageAttachmentLimits = {
        maxImageBytes: 1,
        maxImagesPerMessage: 1,
        maxMessageImageBytes: 1,
        maxImagePixels: 1,
        maxImageDimension: 2000,
        mediaTypes: ['image/png'],
      }

      validateImage(_input: SaveImageAttachment): Promise<void> {
        return Promise.reject(new Error('not used'))
      }

      saveImage(_input: SaveImageAttachment): Promise<ImageAttachmentRef> {
        return Promise.reject(new Error('not used'))
      }

      readImage(value: ImageAttachmentRef): Promise<StoredImageAttachment> {
        return readImage(value)
      }

      override readImageRequest(
        value: ImageAttachmentRef,
        policy: ImageRequestPolicy,
        signal?: AbortSignal,
      ): Promise<RequestImageAttachment> {
        return readImageRequest(value, policy, signal)
      }
    }

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: { openai: { apiKeyEnv: 'PI_TEST_KEY', baseURL: `${server.url}/v1` } },
    })
    await ctx.plugin(LateAttachmentStore)

    const result = await assemble(ctx, {
      provider: 'openai',
      model: 'gpt-4.1',
      messages: [createUserMessage({
        content: [{ type: 'image', attachment: ref }],
        source: { kind: 'plugin', plugin: 'test' },
      })],
    })

    expect(result.finish.kind).toBe('error')
    expect(readImageRequest).toHaveBeenCalledWith(ref, {
      maxPixels: 2048 * 2048,
      maxBytes: 1024 * 1024,
    }, expect.any(AbortSignal))
    expect(server.paths).toEqual(['/v1/responses'])
  })

  it('forces one wire request for an SDK-retryable provider failure', async () => {
    const server = await mockServer([
      {
        status: 429,
        headers: { 'retry-after-ms': '1' },
        body: JSON.stringify({ error: { message: 'retryable provider failure' } }),
      },
      { status: 500, body: JSON.stringify({ error: { message: 'hidden SDK retry' } }) },
      { status: 500, body: JSON.stringify({ error: { message: 'second hidden SDK retry' } }) },
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: { openai: { apiKeyEnv: 'PI_TEST_KEY', baseURL: `${server.url}/v1` } },
    })

    const result = await assemble(ctx, { provider: 'openai', model: 'gpt-4.1', messages: [] })

    expect(result.finish).toMatchObject({ kind: 'error' })
    expect(server.paths).toEqual(['/v1/responses'])
  })

  it('uses OpenAI Responses against an Azure project v1 path with its API key header', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'expected mock failure' } }) }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        openai: {
          apiKeyEnv: 'PI_TEST_KEY',
          baseURL: `${server.url}/api/projects/openai/openai/v1`,
          headers: { 'api-key': 'test-key', Authorization: '' },
        },
      },
    })
    const result = await assemble(ctx, { provider: 'openai', model: 'gpt-5.5', messages: [] })
    expect(result.finish.kind).toBe('error')
    expect(server.paths).toEqual(['/api/projects/openai/openai/v1/responses'])
    expect(server.headers[0]?.['api-key']).toBe('test-key')
    expect(server.headers[0]?.authorization).toBe('')
  })

  it('inherits a future Codex reasoning level into model metadata and the final wire payload', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'captured' } }) }])
    const payload = Buffer
      .from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc_dynamic_reasoning' } }))
      .toString('base64')
    const jwt = `eyJhbGciOiJub25lIn0.${payload}.sig`
    const providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      'openai-codex': {
        apiKeyEnv: 'PI_CODEX_DYNAMIC_JWT',
        baseURL: server.url,
        models: [{ id: 'gpt-5.4' }],
        transport: 'sse',
      },
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai-codex'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve(jwt),
      auth: memoryAuth(),
      reasoningForModel: (provider, model) => provider === 'openai-codex' && model === 'gpt-5.4'
        ? {
          efforts: [
            { id: ReasoningEffortId('low'), name: 'Low' },
            { id: ReasoningEffortId('ultra'), name: 'Ultra', description: 'Future Codex level' },
          ],
          defaultEffort: ReasoningEffortId('ultra'),
        }
        : undefined,
    }))

    await expect(ctx.llm.resolveModelInfo('openai-codex', 'gpt-5.4')).resolves.toMatchObject({
      reasoning: {
        efforts: [
          { id: 'low', name: 'Low' },
          { id: 'ultra', name: 'Ultra', description: 'Future Codex level' },
        ],
        defaultEffort: 'ultra',
      },
    })

    const result = await assemble(ctx, { provider: 'openai-codex', model: 'gpt-5.4', messages: [] })
    expect(result.finish.kind).toBe('error')
    expect(server.paths.length).toBeGreaterThan(0)
    expect(server.paths.every(path => path === '/codex/responses')).toBe(true)
    expect(server.requests[0]).toMatchObject({
      reasoning: { effort: 'ultra' },
    })
  })

  it('sends Codex Fast on the final Responses wire without changing reasoning or other providers', async () => {
    const server = await mockServer([
      { status: 401, body: JSON.stringify({ error: { message: 'fast captured' } }) },
      { status: 401, body: JSON.stringify({ error: { message: 'standard captured' } }) },
    ])
    const providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      'openai-codex': { baseURL: server.url, models: [{ id: 'gpt-6.2-sol' }], transport: 'sse' },
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai-codex'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve('test-key'),
      auth: memoryAuth(),
    }))
    await assemble(ctx, { provider: 'openai-codex', model: 'gpt-6.2-sol', messages: [], serviceTier: 'fast' })
    expect(server.requests[0]).toMatchObject({ service_tier: 'priority' })
    await assemble(ctx, { provider: 'openai-codex', model: 'gpt-6.2-sol', messages: [], serviceTier: 'default' })
    expect(server.requests[1]).not.toHaveProperty('service_tier')
    expect(server.paths).toEqual(['/responses', '/responses'])
  })

  it('keeps the low-level adapter platform-key fallback available to explicit embedders', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'expected mock failure' } }) }])
    const providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      'openai-codex': { baseURL: server.url },
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai-codex'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve('test-key'),
      auth: memoryAuth(),
    }))

    const result = await assemble(ctx, { provider: 'openai-codex', model: 'gpt-5.4', messages: [] })

    expect(result.finish.kind).toBe('error')
    expect(server.paths).toEqual(['/responses'])
    expect(server.headers[0]?.authorization).toBe('Bearer test-key')
    expect(server.headers[0]?.['chatgpt-account-id']).toBeUndefined()
  })

  it('does not let a stale apiKeyEnv override native Codex session authentication', async () => {
    vi.stubEnv('PI_STALE_CODEX_KEY', 'definitely-invalid-platform-key')
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'native auth probe' } }) }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: { 'openai-codex': { apiKeyEnv: 'PI_STALE_CODEX_KEY', baseURL: server.url } },
    })

    await assemble(ctx, { provider: 'openai-codex', model: 'gpt-5.4', messages: [] })

    expect(server.headers.every(headers => headers.authorization !== 'Bearer definitely-invalid-platform-key')).toBe(true)
  })

  it('wraps every Monday tool before the OpenAI Responses wire, including execute_code', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'captured' } }) }])
    const providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      'openai-codex': { baseURL: server.url },
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai-codex'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve('test-key'),
      auth: memoryAuth(),
    }))

    await assemble(ctx, {
      provider: 'openai-codex',
      model: 'gpt-5.4',
      messages: [],
      tools: [{
        name: 'mcp__monday-com-monday-com__create_action',
        description: 'Create action',
        parameters: {
          oneOf: [
            { type: 'object', properties: { board_id: { type: 'string' } } },
            { type: 'object', properties: { item_id: { type: 'string' } } },
          ],
        },
      }, {
        name: 'mcp__monday-com-monday-com__execute_code',
        description: 'Execute code',
        parameters: {
          anyOf: [
            { type: 'object', properties: { code: { type: 'string' } } },
            { type: 'object', properties: { script: { type: 'string' } } },
          ],
        },
      }],
    })

    expect(server.requests).toHaveLength(1)
    const request = server.requests[0] as {
      tools?: Array<{ name?: string; description?: string; parameters?: Record<string, unknown> }>
    }
    for (const name of [
      'mcp__monday-com-monday-com__create_action',
      'mcp__monday-com-monday-com__execute_code',
    ]) {
      const tool = request.tools?.find(candidate => candidate.name === name)
      expect(tool).toBeDefined()
      expect(tool?.parameters).toMatchObject({
        type: 'object',
        properties: { phoenix_arguments: { type: 'object' } },
        required: ['phoenix_arguments'],
        additionalProperties: false,
      })
      expect(tool?.description).toContain('PHOENIX Monday compatibility')
    }
  })

  it('keeps the Codex wire for a ChatGPT access JWT credential', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'expected mock failure' } }) }])
    const payload = Buffer
      .from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc_test' } }))
      .toString('base64')
    const jwt = `eyJhbGciOiJub25lIn0.${payload}.sig`
    const providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      'openai-codex': { baseURL: server.url },
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai-codex'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve(jwt),
      auth: memoryAuth(),
    }))

    const result = await assemble(ctx, { provider: 'openai-codex', model: 'gpt-5.4', messages: [] })

    expect(result.finish.kind).toBe('error')
    // The dialect probe may register twice (streaming upgrade then its SSE
    // fallback); every hit must stay on the Codex wire with its account id.
    expect(server.paths.length).toBeGreaterThan(0)
    expect(server.paths.every(path => path === '/codex/responses')).toBe(true)
    expect(server.headers.some(headers => headers['chatgpt-account-id'] === 'acc_test')).toBe(true)
  })

  it('wraps execute_code on the direct ChatGPT Codex wire before provider validation', async () => {
    const server = await mockServer([
      { status: 401, body: JSON.stringify({ error: { message: 'captured direct Codex request' } }) },
      { status: 401, body: JSON.stringify({ error: { message: 'captured direct Codex fallback request' } }) },
    ])
    const jwtPayload = Buffer
      .from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acc_monday_test' } }))
      .toString('base64')
    const jwt = `eyJhbGciOiJub25lIn0.${jwtPayload}.sig`
    const providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      'openai-codex': {
        baseURL: server.url,
        models: [{ id: 'gpt-5.4' }],
        transport: 'sse',
      },
    }

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai-codex'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve(jwt),
      auth: memoryAuth(),
    }))

    await assemble(ctx, {
      provider: 'openai-codex',
      model: 'gpt-5.4',
      messages: [],
      tools: [{
        name: 'mcp__monday-com-monday-com__execute_code',
        description: 'Execute code',
        parameters: {
          oneOf: [
            { type: 'object', properties: { code: { type: 'string' } } },
            { type: 'object', properties: { script: { type: 'string' } } },
          ],
        },
      }],
    })

    type CapturedTool = { name?: string; parameters?: Record<string, unknown> }
    const findCapturedTool = (value: unknown): CapturedTool | undefined => {
      if (Array.isArray(value)) {
        for (const entry of value) {
          const found = findCapturedTool(entry)
          if (found !== undefined) return found
        }
        return undefined
      }
      if (typeof value !== 'object' || value === null) return undefined
      const record = value as Record<string, unknown>
      if (record.name === 'mcp__monday-com-monday-com__execute_code') return record
      for (const child of Object.values(record)) {
        const found = findCapturedTool(child)
        if (found !== undefined) return found
      }
      return undefined
    }

    const executeCode = server.requests
      .map(request => findCapturedTool(request))
      .find((tool): tool is CapturedTool => tool !== undefined)

    expect(server.paths.length).toBeGreaterThan(0)
    expect(server.paths.every(path => path === '/codex/responses')).toBe(true)
    expect(executeCode).toBeDefined()
    expect(executeCode?.parameters).toMatchObject({
      type: 'object',
      properties: { phoenix_arguments: { type: 'object' } },
      required: ['phoenix_arguments'],
      additionalProperties: false,
    })
    for (const key of ['oneOf', 'anyOf', 'allOf', 'enum', 'const', 'not']) {
      expect(executeCode?.parameters).not.toHaveProperty(key)
    }
  })

  it('fails a claimless JWT on the Codex route before any request with sign-in guidance', async () => {
    const server = await mockServer([{ status: 401, body: JSON.stringify({ error: { message: 'never reached' } }) }])
    // The JWT shape passes the platform-key fallback but carries no
    // chatgpt_account_id claim, so pi-ai's wire would die opaquely; the
    // adapter must say what the route needs instead.
    const payload = Buffer.from(JSON.stringify({ sub: 'user-1' })).toString('base64')
    const jwt = `eyJhbGciOiJub25lIn0.${payload}.sig`
    const providers: Record<string, LlmPiAi.PiAiProviderProfile> = {
      'openai-codex': { baseURL: server.url },
    }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['openai-codex'], new PiAiAdapter({
      profiles: () => resolveProfiles(providers),
      resolveApiKey: () => Promise.resolve(jwt),
      auth: memoryAuth(),
    }))

    const result = await assemble(ctx, { provider: 'openai-codex', model: 'gpt-5.4', messages: [] })

    expect(result.finish).toMatchObject({
      kind: 'error',
      failure: { code: 'AUTH' },
    })
    expect(result.finish.kind === 'error' && result.finish.failure.message.includes('ChatGPT Codex sign-in')).toBe(true)
    expect(server.paths).toEqual([])
  })

  it('normalizes provider context overflow so automatic compaction can recover', async () => {
    const server = await mockServer([{
      status: 400,
      body: JSON.stringify({
        error: {
          message: 'request (259065 tokens) exceeds the available context size (8192 tokens), try increasing it',
          type: 'exceed_context_size_error',
          code: 400,
          n_prompt_tokens: 259065,
          n_ctx: 8192,
        },
      }),
    }])
    const ctx = await harness(server.url)

    const result = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })

    expect(result.finish).toMatchObject({
      kind: 'error',
      failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE },
    })
    expect(server.paths).toEqual(['/chat/completions'])
  })

  it.each([
    [401, 'AUTH'],
    [400, 'INVALID_REQUEST'],
    [429, 'RATE_LIMIT'],
    [500, 'SERVER'],
  ] as const)('maps HTTP %s failures to %s', async (status, code) => {
    const server = await mockServer([{ status, body: JSON.stringify({ error: { message: `provider ${status}` } }) }])
    const ctx = await harness(server.url)
    const result = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(result.finish).toMatchObject({ kind: 'error', failure: { code } })
    expect(server.paths).toEqual(['/chat/completions'])
  })

  it('uses the resolved catalog context window for usage-based overflow detection', async () => {
    const model = getBuiltinModels('deepseek').find(candidate => candidate.id === 'deepseek-v4-flash')
    if (model === undefined) throw new Error('deepseek-v4-flash missing from pi-ai test catalog')
    const events = [
      '{"choices":[{"delta":{"role":"assistant","content":""},"index":0,"finish_reason":null}]}',
      JSON.stringify({
        choices: [{ delta: {}, index: 0, finish_reason: 'stop' }],
        usage: { prompt_tokens: model.contextWindow + 1, completion_tokens: 0 },
      }),
      '[DONE]',
    ]
    const server = await mockServer([{ events }])
    const ctx = await harness(server.url)

    const result = await assemble(ctx, { model: model.id, messages: [] })

    expect(result.finish).toEqual({
      kind: 'error',
      failure: {
        message: `pi-ai detected context overflow for model "${model.id}"`,
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
      },
    })
  })

  it('stops the SDK request when the adapter idle watchdog expires', async () => {
    const server = await mockServer([{ events: textEvents, delayMs: 200 }])
    const ctx = await harness(server.url, { streamIdleTimeoutMs: 20 })

    const result = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'TIMEOUT' } })
    await Promise.race([
      server.responseClosed,
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => { reject(new Error('SDK request did not close after idle timeout')) }, 1_000)
      }),
    ])

    expect(server.paths).toEqual(['/chat/completions'])
    expect(server.closedResponses).toBe(1)
  })
})

describe('provider profile lifecycle', () => {
  it('keeps adapter helpers off the package root', () => {
    for (const helper of [
      'resolveProfiles',
      'toPiContext',
      'toPiReplayState',
      'toPiAssistant',
      'mapStopReason',
      'mapUsage',
      'toStreamChunks',
    ]) expect(LlmPiAi).not.toHaveProperty(helper)
  })

  it('registers every profile atomically and unregisters on dispose', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const fiber = await ctx.plugin(LlmPiAi, {
      providers: {
        openai: {
          retryPolicy: {
            mode: 'always',
            backoff: { initialDelayMs: 25, maxDelayMs: 100, jitterRatio: 0.2 },
          },
        },
        anthropic: {},
      },
    })
    const providers = ctx.llm.listProviders()
    expect(providers.map(provider => provider.id).sort())
      .toEqual([...BUILTIN_PROVIDER_IDS, 'anthropic', 'openai'].sort())
    expect(providers).toContainEqual({ id: 'openai', name: 'openai' })
    expect(providers).toContainEqual({ id: 'anthropic', name: 'anthropic' })
    expect(ctx.llm.providerRetryPolicy('openai')).toEqual({
      mode: 'always',
      initialDelayMs: 25,
      maxDelayMs: 100,
      jitterRatio: 0.2,
    })
    expect(ctx.llm.providerRetryPolicy('anthropic')).toMatchObject({
      mode: 'normal',
      maxRetries: 2,
    })
    await fiber.dispose()
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('exposes the installed pi-ai model catalog through provider-neutral metadata', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, { providers: { openai: {} } })
    const models = await ctx.llm.listModels('openai')
    expect(models.find(model => model.id === 'gpt-4.1')).toEqual({
      provider: 'openai', id: 'gpt-4.1', name: 'GPT-4.1',
      inputModalities: ['text', 'image'],
    })
    expect(models.every(model => model.provider === 'openai')).toBe(true)
    const info = await ctx.llm.resolveModelInfo('openai', 'gpt-4.1')
    expect(typeof info.context?.contextWindow).toBe('number')
  })

  it('exposes pi-ai model thinking levels verbatim without inventing a provider default', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: { deepseek: {}, openai: {} },
    })

    await expect(ctx.llm.resolveModelInfo('deepseek', 'deepseek-v4-flash'))
      .resolves.toMatchObject({
        reasoning: {
          efforts: [
            { id: ReasoningEffortId('off'), name: 'Off' },
            { id: ReasoningEffortId('high'), name: 'High' },
            { id: ReasoningEffortId('max'), name: 'Max' },
          ],
        },
      })
    const extended = await ctx.llm.resolveModelInfo('openai', 'gpt-5.6-sol')
    expect(extended.reasoning?.efforts.map(effort => effort.id)).toEqual([
      ReasoningEffortId('off'),
      ReasoningEffortId('low'),
      ReasoningEffortId('medium'),
      ReasoningEffortId('high'),
      ReasoningEffortId('xhigh'),
      ReasoningEffortId('max'),
    ])
    // A catalog model without reasoning is the same case as a hand-declared
    // one: pi-ai reports the single level `off`, which translates to omitting
    // the reasoning option — exactly what naming no effort already does. The
    // capability is reported unavailable rather than offering that control.
    expect((await ctx.llm.resolveModelInfo('openai', 'gpt-4.1')).reasoning).toBeUndefined()
  })

  it('uses a supported profile reasoning value as the model default and rejects an unsupported one', async () => {
    const supported = new Context()
    await supported.plugin(LlmRuntime)
    await supported.plugin(LlmPiAi, {
      providers: { deepseek: { reasoning: 'max' } },
    })
    await expect(supported.llm.resolveModelInfo('deepseek', 'deepseek-v4-flash'))
      .resolves.toMatchObject({ reasoning: { defaultEffort: ReasoningEffortId('max') } })

    // A profile level this model cannot take DESCRIBES as no default rather
    // than failing: resolveModelInfo builds the model catalog, and a catalog
    // that throws takes its whole provider out of every picker — one mis-set
    // field would hide every model on the route, including the ones that do
    // support the level. The request path below is where it is refused.
    const unsupported = new Context()
    await unsupported.plugin(LlmRuntime)
    await unsupported.plugin(LlmPiAi, {
      providers: { deepseek: { reasoning: 'medium' } },
    })
    const described = await unsupported.llm.resolveModelInfo('deepseek', 'deepseek-v4-flash')
    expect(described.reasoning?.defaultEffort).toBeUndefined()
    expect(described.reasoning?.efforts.length).toBeGreaterThan(0)
    await expect(assemble(unsupported, {
      provider: 'deepseek', model: 'deepseek-v4-flash', messages: [],
    })).resolves.toMatchObject({
      finish: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT' } },
    })

    const disabled = new Context()
    await disabled.plugin(LlmRuntime)
    await disabled.plugin(LlmPiAi, {
      providers: { deepseek: { reasoning: 'off' } },
    })
    await expect(disabled.llm.resolveModelInfo('deepseek', 'deepseek-v4-flash'))
      .resolves.toMatchObject({ reasoning: { defaultEffort: ReasoningEffortId('off') } })
  })

  it('serves declared reasoning efforts to selectors and honours the profile default', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'acme-gateway': {
          apiKeyEnv: 'PI_TEST_KEY',
          api: 'openai-completions',
          baseURL: 'https://acme.test/v1',
          reasoning: 'high',
          models: [{
            id: 'acme-think',
            contextWindow: 65_536,
            maxTokens: 4096,
            reasoningEfforts: { off: null, low: 'low', high: 'high' },
          }],
        },
      },
    })

    // Declared levels reach the same seam catalog metadata does, so the
    // effort picker works for a model pi-ai has never heard of.
    await expect(ctx.llm.resolveModelInfo('acme-gateway', 'acme-think')).resolves.toMatchObject({
      reasoning: {
        efforts: [
          { id: ReasoningEffortId('off'), name: 'Off' },
          { id: ReasoningEffortId('low'), name: 'Low' },
          { id: ReasoningEffortId('high'), name: 'High' },
        ],
        defaultEffort: ReasoningEffortId('high'),
      },
    })
  })

  it('sends the declared wire spelling and refuses undeclared levels before network I/O', async () => {
    vi.stubEnv('PI_TEST_KEY', 'test-key')
    const server = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'acme-gateway': {
          apiKeyEnv: 'PI_TEST_KEY',
          api: 'openai-completions',
          baseURL: `${server.url}/v1`,
          models: [{
            id: 'acme-think',
            contextWindow: 65_536,
            maxTokens: 4096,
            reasoningEfforts: { off: null, high: 'ultra' },
          }],
        },
      },
    })

    await assemble(ctx, {
      provider: 'acme-gateway',
      model: 'acme-think',
      reasoningEffort: ReasoningEffortId('high'),
      messages: [],
    })
    // The declared value, not the canonical level name, goes on the wire.
    expect(server.requests[0]).toMatchObject({ reasoning_effort: 'ultra' })

    const undeclared = await assemble(ctx, {
      provider: 'acme-gateway',
      model: 'acme-think',
      reasoningEffort: ReasoningEffortId('max'),
      messages: [],
    })
    expect(undeclared.finish).toMatchObject({
      kind: 'error',
      failure: { code: 'UNSUPPORTED_REASONING_EFFORT' },
    })
    expect(server.requests).toHaveLength(1)
  })

  it('dispatches the compat-switched dialect on a declared route', async () => {
    vi.stubEnv('PI_TEST_KEY', 'test-key')
    const server = await mockServer([{ events: textEvents }, { events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'acme-gateway': {
          apiKeyEnv: 'PI_TEST_KEY',
          api: 'openai-completions',
          baseURL: `${server.url}/v1`,
          // Without the switch pi-ai guesses the dialect from the endpoint
          // URL, and a private gateway's URL says nothing.
          compat: { thinkingFormat: 'deepseek' },
          models: [{
            id: 'acme-think',
            contextWindow: 65_536,
            maxTokens: 4096,
            reasoningEfforts: { off: null, high: 'high' },
          }],
        },
      },
    })
    const prompt = (effort: string): Promise<unknown> => assemble(ctx, {
      provider: 'acme-gateway',
      model: 'acme-think',
      reasoningEffort: ReasoningEffortId(effort),
      messages: [],
    })

    await prompt('high')
    expect(server.requests[0]).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })

    await prompt('off')
    expect(server.requests[1]).toMatchObject({ thinking: { type: 'disabled' } })
    expect(server.requests[1]).not.toHaveProperty('reasoning_effort')
  })

  it('keeps the system role on a declared route whose gateway rejects the developer one', async () => {
    vi.stubEnv('PI_TEST_KEY', 'test-key')
    const server = await mockServer([{ events: textEvents }, { events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'acme-gateway': {
          apiKeyEnv: 'PI_TEST_KEY',
          api: 'openai-completions',
          baseURL: `${server.url}/v1`,
          models: [
            // pi-ai sends the system prompt as `developer` to a reasoning
            // model whenever its URL detection says the endpoint is OpenAI —
            // which is what an unrecognized private URL resolves to. Most
            // OpenAI-compatible gateways reject that role.
            { id: 'acme-think', reasoningEfforts: { off: null, high: 'high' }, compat: { supportsDeveloperRole: false } },
            { id: 'acme-guess', reasoningEfforts: { off: null, high: 'high' } },
          ],
        },
      },
    })
    const roles = async (model: string): Promise<string[]> => {
      await assemble(ctx, {
        provider: 'acme-gateway',
        model,
        reasoningEffort: ReasoningEffortId('high'),
        system: 'you are a harness',
        messages: [],
      })
      const request = server.requests.at(-1) as { messages: { role: string }[] }
      return request.messages.map(message => message.role)
    }

    expect(await roles('acme-think')).toEqual(['system'])
    // The switch is the only thing that changes it: the same route, same
    // endpoint, same reasoning declaration still gets pi-ai's guess.
    expect(await roles('acme-guess')).toEqual(['developer'])
  })

  it('sends a declared off value as the effort parameter instead of omitting it', async () => {
    vi.stubEnv('PI_TEST_KEY', 'test-key')
    const server = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'acme-gateway': {
          apiKeyEnv: 'PI_TEST_KEY',
          api: 'openai-completions',
          baseURL: `${server.url}/v1`,
          models: [{
            id: 'acme-think',
            contextWindow: 65_536,
            maxTokens: 4096,
            reasoningEfforts: { off: 'none', high: 'high' },
          }],
        },
      },
    })

    // The adapter strips a selected Off to "no reasoning option", and pi-ai's
    // dispatch reads thinkingLevelMap.off exactly then — so the declared value
    // still reaches the wire, which is the README's promise for `off: none`.
    await assemble(ctx, {
      provider: 'acme-gateway',
      model: 'acme-think',
      reasoningEffort: ReasoningEffortId('off'),
      messages: [],
    })
    expect(server.requests[0]).toMatchObject({ reasoning_effort: 'none' })
  })

  it('holds back reasoning_effort when the endpoint cannot take it', async () => {
    vi.stubEnv('PI_TEST_KEY', 'test-key')
    const server = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'acme-gateway': {
          apiKeyEnv: 'PI_TEST_KEY',
          api: 'openai-completions',
          baseURL: `${server.url}/v1`,
          compat: { supportsReasoningEffort: false },
          models: [{
            id: 'acme-think',
            contextWindow: 65_536,
            maxTokens: 4096,
            reasoningEfforts: { off: null, high: 'high' },
          }],
        },
      },
    })

    await assemble(ctx, {
      provider: 'acme-gateway',
      model: 'acme-think',
      reasoningEffort: ReasoningEffortId('high'),
      messages: [],
    })
    expect(server.requests[0]).not.toHaveProperty('reasoning_effort')
  })

  it('accepts absent credentials for pi-ai ambient authentication', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'ambient-key')
    const server = await mockServer([{ events: textEvents }])
    // A profile that names no reference at all is the one case that defers to
    // pi-ai's own provider-native discovery.
    const ctx = await harness(server.url, { apiKeyEnv: undefined })
    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(server.headers[0]?.authorization).toBe('Bearer ambient-key')
  })

  it('falls back to the ambient environment for apiKeyEnv without the credentials seam', async () => {
    vi.stubEnv('PI_CUSTOM_REF_KEY', 'custom-ref-key')
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness(server.url, { apiKey: undefined, apiKeyEnv: 'PI_CUSTOM_REF_KEY' })
    await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(server.headers[0]?.authorization).toBe('Bearer custom-ref-key')
  })

  it('fails a named-but-missing apiKeyEnv instead of using another ambient key', async () => {
    // The exact confusion this guards: the named reference is empty while an
    // unrelated provider key sits in the environment. Deferring to pi-ai's own
    // discovery here would authenticate as another tenant.
    vi.stubEnv('PI_CUSTOM_REF_KEY', '')
    vi.stubEnv('DEEPSEEK_API_KEY', 'ambient-key')
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness(server.url, { apiKey: undefined, apiKeyEnv: 'PI_CUSTOM_REF_KEY' })
    const first = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(first.finish).toMatchObject({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } })
    const second = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [] })
    expect(second.finish.kind).toBe('error')
    if (second.finish.kind !== 'error') throw new Error('expected an error finish')
    expect(second.finish.failure.message).toMatch(/provider route "deepseek".*PI_CUSTOM_REF_KEY/s)
    expect(server.requests).toHaveLength(0)
  })

  it('validates empty, underspecified, legacy-shaped, and explicitly blank profiles', () => {
    expect(DEFAULT_MAX_REQUEST_IMAGE_BYTES).toBe(20 * 1024 * 1024)
    // Empty and omitted dicts are the dormant zero-route posture, not errors.
    expect(resolveProfiles({}).size).toBe(0)
    expect(resolveProfiles(undefined).size).toBe(0)
    expect(() => resolveProfiles({ '': {} })).toThrow(/non-empty/)
    // A route the installed catalog does not ship is allowed, but it has no
    // defaults to fall back on: it must describe its own models.
    expect(() => resolveProfiles({ 'not-real': {} })).toThrow(/resolves no models/)
    // The pre-release array shape and its per-profile provider field fail
    // loud with migration directions instead of half-working.
    expect(() => resolveProfiles([{ provider: 'openai' }] as never)).toThrow(/dict keyed by provider/)
    expect(() => resolveProfiles({ openai: { provider: 'openai' } as never })).toThrow(/moved to the providers dict key/)
    expect(() => resolveProfiles({ openai: { baseURL: '' } })).toThrow(/empty baseURL/)
    expect(() => resolveProfiles({ openai: { apiKeyEnv: 'not-a-var!' } })).toThrow(/must match/)
    expect(() => resolveProfiles({ openai: { maxRequestImageBytes: 0 } })).toThrow(/maxRequestImageBytes/)
    expect(resolveProfiles({ openai: {} }).get('openai')?.maxRequestImageBytes)
      .toBe(DEFAULT_MAX_REQUEST_IMAGE_BYTES)
    expect(resolveProfiles({ openai: { maxRequestImageBytes: 1024 } }).get('openai')?.maxRequestImageBytes)
      .toBe(1024)
  })

  it.each(['maxRetries', 'maxRetryDelayMs'] as const)(
    'rejects removed profile field %s instead of silently restoring hidden SDK retries',
    async (field) => {
      const legacy = { [field]: 2 }
      expect(() => resolveProfiles({ openai: legacy })).toThrow(/removed.*agent recovery/i)
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      await expect(ctx.plugin(LlmPiAi, { providers: { openai: legacy } }))
        .rejects.toThrow(/removed.*agent recovery/i)
    },
  )

  it('rejects invalid stream tunables at plugin load', async () => {
    const invalid = [
      { timeoutMs: -1 },
      { websocketConnectTimeoutMs: -1 },
      { streamIdleTimeoutMs: 0 },
      { streamIdleTimeoutMs: Number.NaN },
      { streamIdleTimeoutMs: MAX_TIMER_DELAY_MS + 1 },
      { maxRequestImageBytes: 0 },
      { maxRequestImageBytes: 1.5 },
      { maxRequestImageBytes: Number.NaN },
    ]
    for (const entry of invalid) {
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      await expect(ctx.plugin(LlmPiAi, { providers: { openai: { ...entry } } }))
        .rejects.toThrow()
    }
  })

  it('rejects invalid nested retryPolicy at the provider-profile boundary', async () => {
    expect(() => resolveProfiles({
      openai: { retryPolicy: { mode: 'always', backoff: { jitterRatio: -1 } } },
    })).toThrow(/retryPolicy\.backoff\.jitterRatio/)

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await expect(ctx.plugin(LlmPiAi, {
      providers: { openai: { retryPolicy: { mode: 'normal', maxRetries: -1 } } },
    })).rejects.toThrow(/retryPolicy/)
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('constructs the adapter directly and rejects routes it does not own', async () => {
    const adapter = adapterOf({ openai: {} })
    await expect(adapter.listModels('anthropic')).rejects.toMatchObject({ code: 'NO_ADAPTER' })
    await expect(adapter.resolveModel('anthropic', 'claude-sonnet-4'))
      .rejects.toMatchObject({ code: 'NO_ADAPTER' })
    await expect(adapter.resolveModel('openai', 'not-a-catalog-model'))
      .rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
    await expect((async () => {
      for await (const _chunk of adapter.stream({ provider: 'anthropic', model: 'claude-sonnet-4', messages: [] })) { /* drain */ }
    })()).rejects.toMatchObject({ code: 'NO_ADAPTER' })
    expect(new LlmError('x', 'X')).toBeInstanceOf(Error)
  })

  it('advertises current DeepSeek Flash aliases as vision-capable before provider I/O', async () => {
    const adapter = adapterOf({ deepseek: {} })
    await expect(adapter.resolveModel('deepseek', 'deepseek-flash')).resolves.toMatchObject({
      id: 'deepseek-flash',
      inputModalities: ['text', 'image'],
    })
    await expect(adapter.resolveModel('deepseek', 'deepseek-v4-flash')).resolves.toMatchObject({
      id: 'deepseek-v4-flash',
      inputModalities: ['text', 'image'],
    })
  })

  it('preserves image capability for the explicitly configured DeepSeek experimental Flash route', async () => {
    const model = 'deepseek-v4-flash-vision-exp'
    const adapter = adapterOf({ deepseek: { models: [{ id: model }] } })
    await expect(adapter.resolveModel('deepseek', model)).resolves.toMatchObject({
      id: model,
      inputModalities: ['text', 'image'],
    })
  })

  it('dispatches the old PHOENIX V4.1 Flash selector with DeepSeek\'s canonical wire id', async () => {
    const server = await mockServer([{ events: textEvents }])
    const ctx = await harness(server.url, { models: [{ id: 'deepseek-v4.1-flash' }] })

    await assemble(ctx, { model: 'deepseek-v4.1-flash', messages: [] })

    expect(server.requests[0]).toMatchObject({ model: 'deepseek-flash' })
  })

  it('rejects genuinely unsupported or unresolved image input before provider I/O', async () => {
    const adapter = adapterOf({ openai: {}, deepseek: {} })
    const drain = async (options: Parameters<PiAiAdapter['stream']>[0]): Promise<void> => {
      for await (const _chunk of adapter.stream(options)) { /* drain */ }
    }

    await expect(drain({
      provider: 'openai',
      model: 'gpt-4.1',
      messages: [createUserMessage({
        content: [{ type: 'image', attachment: IMAGE_REF }],
        source: { kind: 'plugin', plugin: 'test' },
      })],
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
    await expect(drain({
      provider: 'openai',
      model: 'gpt-4.1',
      messages: [createUserMessage({
        content: [{
          type: 'tool-result',
          toolCallId: 'call-outer' as never,
          content: [{
            type: 'tool-result',
            toolCallId: 'call-inner' as never,
            content: [{ type: 'image', attachment: IMAGE_REF }],
          }],
        }],
        source: { kind: 'plugin', plugin: 'test' },
      })],
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  })

  it('times out a silent Codex MCP stream earlier without changing other providers or explicit overrides', () => {
    const automatic = resolveProfiles({ 'openai-codex': {}, deepseek: {} })
    expect(automatic.get('openai-codex')?.streamIdleTimeoutMs).toBe(DEFAULT_CODEX_STREAM_IDLE_TIMEOUT_MS)
    expect(DEFAULT_CODEX_STREAM_IDLE_TIMEOUT_MS).toBe(90_000)
    expect(automatic.get('deepseek')?.streamIdleTimeoutMs).toBe(DEFAULT_STREAM_IDLE_TIMEOUT_MS)

    const customized = resolveProfiles({ 'openai-codex': { streamIdleTimeoutMs: 240_000 } })
    expect(customized.get('openai-codex')?.streamIdleTimeoutMs).toBe(240_000)
  })

  it('validates profiles at the shared resolver boundary', () => {
    expect(() => resolveProfiles({
      openai: { streamIdleTimeoutMs: 0 },
    })).toThrow(/streamIdleTimeoutMs.*positive finite/)
    expect(() => resolveProfiles({
      openai: { streamIdleTimeoutMs: MAX_TIMER_DELAY_MS + 1 },
    })).toThrow(/streamIdleTimeoutMs.*no greater/)
  })
})

describe('abort wiring', () => {
  it('preserves an unknown pre-dispatch adapter Error exactly', async () => {
    const original = new Error('SDK context conversion exploded')
    const message = Object.defineProperty({}, 'content', {
      get() { throw original },
    })
    const adapter = adapterOf({ deepseek: {} })
    const drain = async (): Promise<void> => {
      for await (const _chunk of adapter.stream({
        provider: 'deepseek',
        model: 'deepseek-v4-flash',
        messages: [message as never],
      })) { /* drain */ }
    }

    await expect(drain()).rejects.toBe(original)
  })

  it('lets a concurrent caller abort classify a pre-dispatch adapter failure', async () => {
    const controller = new AbortController()
    const original = new Error('conversion lost its caller')
    const message = Object.defineProperty({}, 'content', {
      get() {
        controller.abort('caller cancelled during conversion')
        throw original
      },
    })
    const adapter = adapterOf({ deepseek: {} })
    const drain = async (): Promise<void> => {
      for await (const _chunk of adapter.stream({
        provider: 'deepseek',
        model: 'deepseek-v4-flash',
        messages: [message as never],
        signal: controller.signal,
      })) { /* drain */ }
    }

    await expect(drain()).rejects.toMatchObject({ code: 'ABORTED', cause: original })
  })

  it('resolves catalog endpoints without an override before honoring pre-abort', async () => {
    const adapter = adapterOf({ deepseek: {} })
    const controller = new AbortController()
    controller.abort('already stopped')
    const chunks = []
    for await (const chunk of adapter.stream({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      messages: [],
      signal: controller.signal,
    })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
  })

  it('honors a pre-aborted caller signal', async () => {
    const server = await mockServer([{ events: textEvents, delayMs: 20 }])
    const ctx = await harness(server.url)
    const controller = new AbortController()
    controller.abort('already stopped')
    const result = await assemble(ctx, { model: 'deepseek-v4-flash', messages: [], signal: controller.signal })
    expect(result.finish.kind).toBe('aborted')
  })

  it('forwards an abort that arrives while provider streaming is active', async () => {
    const server = await mockServer([{ events: textEvents, delayMs: 30 }])
    const ctx = await harness(server.url)
    const controller = new AbortController()
    const resultPromise = assemble(ctx, {
      model: 'deepseek-v4-flash', messages: [], signal: controller.signal,
    })
    setTimeout(() => { controller.abort('stopped during stream') }, 10)
    const result = await resultPromise
    expect(result.finish.kind).toBe('aborted')
  })

  it('aborts upstream when a consumer stops early', async () => {
    const server = await mockServer([{ events: textEvents, delayMs: 30 }])
    const ctx = await harness(server.url)
    for await (const chunk of ctx.llm.stream({ provider: 'deepseek', model: 'deepseek-v4-flash', messages: [] })) {
      if (chunk.type === 'block-start') break
    }
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(server.requests).toHaveLength(1)
  })
})
