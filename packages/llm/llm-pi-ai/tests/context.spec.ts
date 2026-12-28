import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { AttachmentId, ImageVariantId } from '@phoenix-ai/dsh-attachment'
import type {
  AttachmentStore,
  FileAttachmentRef,
  ImageAttachmentRef,
  ImageRequestPolicy,
  RequestImageAttachment,
  StoredFileAttachment,
} from '@phoenix-ai/dsh-attachment'
import { CallId, createMessage, createUserMessage, OFFLOADED_IMAGE_TEXT } from '@phoenix-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message } from '@phoenix-ai/dsh-llm'
import { projectCompletedLocalEcg, measurePhoenixLocalTextTurn, estimateGenerateOptionsTokens, fitGenerateOptionsToContext, fitPhoenixLocalTextTurn, minimumPhoenixLocalRecoveryContext, minimumPhoenixLocalWorkingContext, recoverPhoenixLocalVirtualHistory, toPiContext } from '../src/context.ts'
import { toPiAssistant } from '../src/replay.ts'

describe('local recovery window sizing', () => {
  it('computes the real Phoenix greeting floor independently of cold model admission', () => {
    expect(minimumPhoenixLocalWorkingContext(3581, 2048)).toBe(8192)
    expect(minimumPhoenixLocalWorkingContext(3581, 2048, 4096)).toBeUndefined()
    expect(minimumPhoenixLocalWorkingContext(11702, 2048)).toBe(20480)
    expect(minimumPhoenixLocalWorkingContext(1000, 512)).toBe(4096)
  })

  it('expands a small agent window for the full reply reserve without repeatedly growing a fitting context', () => {
    expect(minimumPhoenixLocalRecoveryContext(1000, 2048, 4096, 262144)).toBe(8192)
    expect(minimumPhoenixLocalRecoveryContext(1000, 2048, 8192, 262144)).toBeUndefined()
    expect(minimumPhoenixLocalRecoveryContext(11702, 2048, 4096, 262144)).toBe(20480)
  })
  it('admits intermediate windows for any task without weakening reserves', () => {
    expect(minimumPhoenixLocalRecoveryContext(5918, 2048, 4096)).toBe(12288)
    expect(minimumPhoenixLocalRecoveryContext(3000, 512, 4096)).toBe(8192)
    expect(minimumPhoenixLocalRecoveryContext(11702, 2048, 4096)).toBe(20480)
    expect(minimumPhoenixLocalRecoveryContext(50000, 2048, 4096)).toBeUndefined()
    expect(minimumPhoenixLocalRecoveryContext(5918, 2048, 32768)).toBeUndefined()
    expect(minimumPhoenixLocalRecoveryContext(50000, 2048, 4096, 262144)).toBe(57344)
    expect(minimumPhoenixLocalRecoveryContext(200000, 2048, 32768, 262144)).toBe(208896)
    expect(minimumPhoenixLocalRecoveryContext(255000, 2048, 131072, 262144)).toBe(262144)
    expect(minimumPhoenixLocalRecoveryContext(260000, 2048, 131072, 262144)).toBeUndefined()
    expect(minimumPhoenixLocalRecoveryContext(200000, 2048, 32768, 131072)).toBeUndefined()
    expect(minimumPhoenixLocalRecoveryContext(94000, 2048, 32768, 100700)).toBe(100700)
  })
})

const ref: ImageAttachmentRef = {
  attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`),
  mediaType: 'image/png',
  bytes: 1,
  width: 1,
  height: 1,
}

function requestImage(value: ImageAttachmentRef, data: Uint8Array): RequestImageAttachment {
  return {
    variantId: ImageVariantId(`sha256:${'b'.repeat(64)}`),
    attachment: value,
    data,
    mediaType: value.mediaType,
    bytes: data.byteLength,
    width: value.width,
    height: value.height,
    depth: 'uchar',
    space: 'srgb',
    hasAlpha: value.mediaType === 'image/png',
  }
}

function projectionStore(
  readImageRequest: (
    value: ImageAttachmentRef,
    policy: ImageRequestPolicy,
    signal?: AbortSignal,
  ) => Promise<RequestImageAttachment> = vi.fn((value: ImageAttachmentRef) => (
    Promise.resolve(requestImage(value, Uint8Array.of(1)))
  )),
): AttachmentStore {
  return { readImageRequest } as unknown as AttachmentStore
}

function fileRef(overrides: Partial<FileAttachmentRef> = {}): FileAttachmentRef {
  return {
    attachmentId: AttachmentId(`sha256:${'f'.repeat(64)}`),
    mediaType: 'text/plain',
    bytes: 11,
    name: 'notes.txt',
    ...overrides,
  }
}

function fileStore(
  readFile: (value: FileAttachmentRef, signal?: AbortSignal) => Promise<StoredFileAttachment>,
): AttachmentStore {
  return { readFile } as unknown as AttachmentStore
}

const attachments = projectionStore()

function request(messages: GenerateOptions['messages']): GenerateOptions {
  return {
    provider: 'openai',
    model: 'gpt-4.1',
    system: 'system prompt',
    tools: [{ name: 'lookup', description: 'look up', parameters: { type: 'object' } }],
    messages,
  }
}

function user(content: ContentBlock[]): Message {
  return createUserMessage({ content, source: { kind: 'plugin', plugin: 'test' } })
}

function history(role: 'system' | 'assistant', content: ContentBlock[]): Message {
  return createMessage({ role, content, source: { kind: 'plugin', plugin: 'test' } })
}

describe('Phoenix Local human role boundary', () => {
  const human = createUserMessage({ content: [{ type: 'text', text: 'crea un juego sencillo' }], source: { kind: 'user' } })
  const profile = createUserMessage({ content: [{ type: 'text', text: 'Private user profile: human name and family.' }],
    source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt' } })
  const skill = createUserMessage({ content: [{ type: 'text', text: 'Game skill instructions' }],
    source: { kind: 'skill-invocation', form: 'instructions', name: 'game-development' } as never })
  it('puts the actual human request last after profile and skill injections without changing durable history', async () => {
    const options: GenerateOptions = { ...request([human, profile, skill]), provider: 'phoenix-local', model: 'phoenix-local' }
    const projected = toPiContext(options)
    expect(projected.messages.map(message => message.role === 'user' ? message.content : null))
      .toEqual(['Private user profile: human name and family.', 'Game skill instructions', 'crea un juego sencillo'])
    const withAttachments = await toPiContext(options, attachments)
    expect(withAttachments.messages.map(message => message.role)).toEqual(['user', 'user', 'user'])
    expect(withAttachments.messages.at(-1)).toMatchObject({ role: 'user', content: 'crea un juego sencillo' })
    expect(options.messages).toEqual([human, profile, skill])
  })
  it('keeps runtime-augmented skill catalogs before the human request', () => {
    const catalog = createUserMessage({
      content: [{ type: 'text', text: 'Available game skills' }],
      source: { kind: 'skill-catalog', form: 'catalog', entries: [] } as never,
    })
    const options: GenerateOptions = { ...request([human, catalog, skill]), provider: 'phoenix-local' }
    expect(toPiContext(options).messages.map(message => message.role === 'user' ? message.content : null))
      .toEqual(['Available game skills', 'Game skill instructions', 'crea un juego sencillo'])
    expect(options.messages).toEqual([human, catalog, skill])
  })

  it('does not move the human request across an unrelated plugin message', () => {
    const plugin = createUserMessage({
      content: [{ type: 'text', text: 'Unrelated plugin event' }],
      source: { kind: 'plugin', plugin: 'other-plugin' },
    })
    const options: GenerateOptions = { ...request([human, profile, plugin]), provider: 'phoenix-local' }
    expect(toPiContext(options).messages.map(message => message.role === 'user' ? message.content : null))
      .toEqual(['crea un juego sencillo', 'Private user profile: human name and family.', 'Unrelated plugin event'])
  })

  it('replays the same local prefix after assistant replies and subsequent turns', () => {
    const answer = history('assistant', [{ type: 'text', text: 'working' }])
    const original = toPiContext({ ...request([human, profile, skill]), provider: 'phoenix-local' })
    const later = toPiContext({ ...request([human, profile, skill, answer, human]), provider: 'phoenix-local' })
    expect(later.messages.slice(0, 3)).toEqual(original.messages)
    expect(later.messages[3]?.role).toBe('assistant')
  })

  it('does not reorder cloud requests or cross an assistant boundary', () => {
    const cloud = toPiContext(request([human, profile]))
    expect(cloud.messages.at(-1)).toMatchObject({ role: 'user', content: 'Private user profile: human name and family.' })
    const answer = history('assistant', [{ type: 'text', text: 'working' }])
    const local = toPiContext({ ...request([human, answer, skill]), provider: 'phoenix-local' })
    expect(local.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user'])
  })
})

describe('Phoenix Local capability-preserving context pressure', () => {
  const big = 'a'.repeat(400_000)

  it('keeps the original identity and reports overflow rather than denying agent capabilities', () => {
    const latest = user([{ type: 'text', text: 'hola' }])
    const options: GenerateOptions = {
      ...request([latest]), provider: 'phoenix-local', model: 'phoenix-local',
      system: big,
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 768)
    expect(fitted.estimatedTokens).toBeGreaterThan(fitted.inputBudgetTokens)
    expect(fitted.options.system).toBe(big)
    expect(fitted.options.tools?.map(tool => tool.name)).toEqual(['lookup'])
    expect(fitted.options.messages.at(-1)).toBe(latest)
  })

  it('does not silently discard the discovery gateway when the original instructions overflow', () => {
    const latest = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Busca en mi memoria' }] })
    const options: GenerateOptions = {
      ...request([latest]), provider: 'phoenix-local', model: 'phoenix-local', system: big,
      tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }],
    }
    const fitted = fitPhoenixLocalTextTurn(options, 4096, 512)
    expect(fitted.estimatedTokens).toBeGreaterThan(fitted.inputBudgetTokens)
    expect(fitted.options.system).toBe(big)
    expect(fitted.options.tools?.map(tool => tool.name)).toEqual(['tool_search'])
    expect(fitted.options.messages.at(-1)).toBe(latest)
  })

  it('preserves explicitly tool-free instructions instead of substituting a different assistant', () => {
    const latest = user([{ type: 'text', text: 'hola' }])
    const options: GenerateOptions = {
      ...request([latest]), provider: 'phoenix-local', model: 'phoenix-local', system: big, tools: [],
    }
    const fitted = fitPhoenixLocalTextTurn(options, 4096, 512)
    expect(fitted.estimatedTokens).toBeGreaterThan(fitted.inputBudgetTokens)
    expect(fitted.options.system).toBe(big)
    expect(fitted.options.tools).toEqual([])
  })

  it('does not discard tools or persona when local input has ample reply room', () => {
    const options: GenerateOptions = {
      ...request([user([{ type: 'text', text: 'hola' }])]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: 'Kira responde en español.',
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 768)
    expect(fitted.options).toBe(options)
    expect(fitted.compacted).toBe(false)
    expect(fitted.inputBudgetTokens).toBe(11_008)
  })

  it('provides answer room for a short turn in a 4096-token local window', () => {
    const options: GenerateOptions = {
      ...request([user([{ type: 'text', text: 'hola' }])]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
    }
    const fitted = fitPhoenixLocalTextTurn(options, 4096, 768)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.inputBudgetTokens).toBe(1_792)
    expect(fitted.compacted).toBe(false)
  })

  it('does not discard in-flight tool cycles to hide a context failure', () => {
    const latest = user([{ type: 'text', text: 'ejecuta la herramienta' }])
    const toolActivity = history('assistant', [{ type: 'text', text: 'Call underway' }])
    const options: GenerateOptions = {
      ...request([latest, toolActivity]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: big,
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 256)
    expect(fitted.estimatedTokens).toBeGreaterThan(fitted.inputBudgetTokens)
    expect(fitted.options.system).toBe(big)
  })

  it('does not answer an older greeting when the latest message contains an image', () => {
    const oldGreeting = user([{ type: 'text', text: 'hola' }])
    const imageRequest = user([{ type: 'image', attachment: ref }])
    const options: GenerateOptions = {
      ...request([oldGreeting, imageRequest]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: big,
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 256)
    expect(fitted.estimatedTokens).toBeGreaterThan(fitted.inputBudgetTokens)
    expect(fitted.options.messages.at(-1)).toBe(imageRequest)
  })

  it('does not silently truncate an oversized latest human message', () => {
    const latest = user([{ type: 'text', text: 'x'.repeat(80_000) }])
    const options: GenerateOptions = {
      ...request([latest]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: big,
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 256)
    expect(fitted.estimatedTokens).toBeGreaterThan(fitted.inputBudgetTokens)
    expect(fitted.options.messages.at(-1)).toBe(latest)
  })

  it('leaves a fitting local request untouched with tools available', () => {
    const options: GenerateOptions = {
      ...request([user([{ type: 'text', text: 'sumar 17 y 25' }])]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 256)
    expect(fitted.options).toBe(options)
    expect(fitted.compacted).toBe(false)
  })
})

describe('pi-ai request context conversion', () => {
  it('reserves usable prompt space for a 4096-token local Qwen model', () => {
    const options = request([user([{ type: 'text', text: 'hola' }])])
    const fitted = fitGenerateOptionsToContext(options, 4096, 256)
    expect(fitted.inputBudgetTokens).toBe(3328)
    expect(fitted.estimatedTokens).toBeLessThan(fitted.inputBudgetTokens)
    expect(fitted.options).toBe(options)
    expect(fitted.compacted).toBe(false)
  })

  it('limits response reserve on a compact context rather than leaving only one input token', () => {
    const options = request([user([{ type: 'text', text: 'Saluda en una oración' }])])
    const fitted = fitGenerateOptionsToContext(options, 4096, 4096)
    expect(fitted.inputBudgetTokens).toBe(2560)
    expect(fitted.estimatedTokens).toBeLessThan(fitted.inputBudgetTokens)
  })

  it('compacts auxiliary catalog and tool schema prose before output room collapses', () => {
    const huge = 'x'.repeat(100_000)
    const catalog = createUserMessage({
      content: [{ type: 'text', text: huge }],
      source: {
        kind: 'skill-catalog',
        form: 'catalog',
        entries: Array.from({ length: 300 }, (_, index) => ({
          name: `skill-${index}`,
          description: huge.slice(0, 200),
        })),
      } as never,
    })
    const userMessage = createUserMessage({
      content: [{ type: 'text', text: 'hello from the user' }],
      source: { kind: 'user' },
    })
    const options: GenerateOptions = {
      provider: 'openrouter',
      model: 'openrouter/free',
      system: 'system',
      maxTokens: 4096,
      messages: [catalog, userMessage],
      tools: [{
        name: 'lookup',
        description: huge,
        parameters: {
          type: 'object',
          description: huge,
          properties: {
            query: { type: 'string', description: huge },
          },
          required: ['query'],
        },
      }],
    }

    const before = estimateGenerateOptionsTokens(options)
    const fitted = fitGenerateOptionsToContext(options, 20_000, 4096)

    expect(fitted.compacted).toBe(true)
    expect(fitted.estimatedTokens).toBeLessThan(before)
    expect(fitted.options.messages[1]).toEqual(userMessage)
    expect(fitted.options.messages[0]?.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Available skills (compact index') as string,
    })
    expect(fitted.options.tools?.[0]?.description.length).toBeLessThanOrEqual(160)
    expect(fitted.options.tools?.[0]?.parameters).toEqual({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    })
  })


  it('budgets an oversized tool catalog and keeps tools relevant to the latest user request', () => {
    const userMessage = createUserMessage({
      content: [{ type: 'text', text: 'search the customer records for ana' }],
      source: { kind: 'user' },
    })
    const tools = Array.from({ length: 160 }, (_, index) => ({
      name: index === 159 ? 'search_customer_records' : `utility_${index}`,
      description: index === 159 ? 'Search customer records.' : 'Generic utility.',
      parameters: {
        type: 'object',
        properties: Object.fromEntries(Array.from({ length: 18 }, (_, property) => [
          `field_${property}`,
          { type: 'string', enum: ['a', 'b', 'c'] },
        ])),
      },
    }))
    const options: GenerateOptions = {
      provider: 'openrouter',
      model: 'openrouter/free',
      messages: [userMessage],
      tools,
      maxTokens: 4096,
    }

    const fitted = fitGenerateOptionsToContext(options, 12_000, 4096)

    expect(fitted.compacted).toBe(true)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.options.tools?.length).toBeLessThan(tools.length)
    expect(fitted.options.tools?.some(tool => tool.name === 'search_customer_records')).toBe(true)
    expect(fitted.options.messages).toEqual([userMessage])
  })

  it('fits the free router by dropping an older complete tool turn while keeping the active request', () => {
    const human = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const previous = human('Read the old source')
    const current = human('puedes darme el consumo de energia en mi pc')
    const oldId = CallId('old-search')
    const source = { kind: 'model' as const, provider: 'openrouter', model: 'openrouter/free' }
    const oldCall = createMessage({ role: 'assistant', source,
      content: [{ type: 'tool-call', id: oldId, name: 'search', arguments: '{}' }] })
    const oldOutput = createUserMessage({ source: { kind: 'tool', callId: oldId }, content: [
      { type: 'tool-result', toolCallId: oldId, content: [{ type: 'text', text: 'a'.repeat(869_400) }] },
    ] })
    const oldAnswer = createMessage({ role: 'assistant', source, content: [{ type: 'text', text: 'Completed.' }] })
    const policy = history('system', [{ type: 'text', text: 'Preserve authorized tool boundaries.' }])
    const messages = [
      previous, oldCall, oldOutput, oldAnswer, policy, current,
    ]
    const options = { ...request(messages), provider: 'openrouter', model: 'openrouter/free' }

    const result = fitGenerateOptionsToContext(options, 200_000, 4096)

    expect(result.inputBudgetTokens).toBe(191_808)
    expect(result.estimatedTokens).toBeLessThan(result.inputBudgetTokens)
    expect(result.options.messages).toEqual([policy, current])
    expect(options.messages).toEqual(messages)

    const unfinished = fitGenerateOptionsToContext({ ...options, messages: [previous, oldCall, oldOutput, current] }, 200_000, 4096)
    expect(unfinished.estimatedTokens).toBeGreaterThan(unfinished.inputBudgetTokens)
    expect(unfinished.options.messages).toContain(oldOutput)
  })

  it('preserves the exact user content and refuses oversized requests rather than silently truncating', () => {
    const message = user([{ type: 'text', text: 'd'.repeat(800_000) }])
    const source = request([message])
    const narrow = fitGenerateOptionsToContext(source, 131_072, 4096)
    expect(narrow.estimatedTokens).toBeGreaterThan(narrow.inputBudgetTokens)
    expect(narrow.options.messages.at(-1)).toEqual(message)
    const expanded = fitGenerateOptionsToContext(source, 262_144, 4096)
    expect(expanded.estimatedTokens).toBeLessThan(expanded.inputBudgetTokens)
    expect(expanded.options.messages.at(-1)).toEqual(message)
  })

  it('leaves requests untouched when they already preserve reply room', () => {
    const options = request([user([{ type: 'text', text: 'small request' }])])
    const fitted = fitGenerateOptionsToContext(options, 200_000, 4096)

    expect(fitted.compacted).toBe(false)
    expect(fitted.options).toBe(options)
  })

  it('does not repeatedly stringify an unchanged tool schema on later estimates', () => {
    let serializations = 0
    const tool = {
      name: 'large_lookup',
      description: 'lookup',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
      toJSON: () => {
        serializations += 1
        return {
          name: 'large_lookup',
          description: 'lookup',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
        }
      },
    } as unknown as NonNullable<GenerateOptions['tools']>[number]
    const options: GenerateOptions = {
      provider: 'openrouter',
      model: 'free',
      messages: [user([{ type: 'text', text: 'hello' }])],
      tools: [tool],
    }

    const first = estimateGenerateOptionsTokens(options)
    const second = estimateGenerateOptionsTokens(options)

    expect(first).toBe(second)
    expect(serializations).toBe(1)
  })

  it('omits absent and empty request-level optional fields', () => {
    const base = { provider: 'openai', model: 'gpt-4.1', messages: [] }
    expect(toPiContext(base)).toEqual({ messages: [] })
    expect(toPiContext({ ...base, tools: [] })).toEqual({ messages: [] })
  })

  it('converts complete text-only history and rejects nested images without storage', () => {
    const callId = CallId('call-1')
    expect(toPiContext(request([
      history('system', [{ type: 'text', text: 'history system' }]),
      history('assistant', [{ type: 'tool-call', id: callId, name: 'lookup', arguments: '{}' }]),
      user([
        { type: 'text', text: 'after tool' },
        {
          type: 'tool-result',
          toolCallId: callId,
          content: [{ type: 'text', text: '' }],
        },
      ]),
    ]))).toMatchObject({
      systemPrompt: 'system prompt',
      tools: [{ name: 'lookup' }],
      messages: [
        { role: 'user', content: 'history system' },
        { role: 'assistant' },
        { role: 'user', content: 'after tool' },
        {
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'lookup',
          content: [{ type: 'text', text: '(no output)' }],
          isError: false,
        },
      ],
    })

    expect(() => toPiContext(request([user([{
      type: 'tool-result',
      toolCallId: callId,
      content: [{ type: 'image', attachment: ref }],
    }])]))).toThrow(/durable attachment service/)
  })

  it('resolves user and tool-result images while preserving explicit fallbacks', async () => {
    const callId = CallId('missing-call')
    const knownCallId = CallId('known-call')
    const context = await toPiContext(request([
      user([{ type: 'text', text: '' }]),
      history('assistant', [
        { type: 'text', text: 'calling' },
        { type: 'tool-call', id: knownCallId, name: 'lookup', arguments: '{}' },
      ]),
      user([
        { type: 'image', attachment: ref },
        { type: 'text', text: 'caption' },
        { type: 'reasoning', text: 'ignored' },
      ]),
      user([{
        type: 'tool-result',
        toolCallId: knownCallId,
        content: [{ type: 'text', text: '' }],
      }]),
      user([{
        type: 'tool-result',
        toolCallId: callId,
        isError: true,
        content: [
          { type: 'tool-result', toolCallId: callId, content: [] },
          { type: 'image', attachment: ref },
        ],
      }]),
    ]), attachments)

    expect(context.messages).toEqual([
      { role: 'user', content: '', timestamp: 0 },
      expect.objectContaining({ role: 'assistant' }),
      {
        role: 'user',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${ref.attachmentId}`) as string },
          { type: 'image', data: 'AQ==', mimeType: 'image/png' },
          { type: 'text', text: 'caption' },
        ],
        timestamp: 0,
      },
      {
        role: 'toolResult',
        toolCallId: 'known-call',
        toolName: 'lookup',
        content: [{ type: 'text', text: '(no output)' }],
        isError: false,
        timestamp: 0,
      },
      {
        role: 'toolResult',
        toolCallId: 'missing-call',
        toolName: 'unknown',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${ref.attachmentId}`) as string },
          { type: 'image', data: 'AQ==', mimeType: 'image/png' },
        ],
        isError: true,
        timestamp: 0,
      },
    ])
  })

  it('projects durable file attachments into the pi-ai user message', async () => {
    const ref = fileRef()
    const context = await toPiContext(request([user([
      { type: 'file', attachment: ref },
      { type: 'text', text: 'Summarize the attachment.' },
    ])]), fileStore(async value => ({
      ref: value,
      data: new TextEncoder().encode('hello world'),
    })))

    expect(context.messages).toEqual([{
      role: 'user',
      content: expect.stringContaining('Attached file "notes.txt" (text/plain, 11 bytes):\nhello world\nSummarize the attachment.') as string,
      timestamp: 0,
    }])
  })

  it('keeps binary attachments visible without trying to decode their bytes', async () => {
    const ref = fileRef({ mediaType: 'application/pdf', name: 'report.pdf', bytes: 3 })
    const context = await toPiContext(request([user([
      { type: 'file', attachment: ref },
    ])]), fileStore(async value => ({
      ref: value,
      data: Uint8Array.of(0, 255, 1),
    })))

    expect(context.messages).toEqual([{
      role: 'user',
      content: 'Attached binary file "report.pdf" (application/pdf, 3 bytes).\n',
      timestamp: 0,
    }])
  })

  it('recursively converts nested tool-result text and images', async () => {
    const callId = CallId('nested-call')
    const context = await toPiContext(request([user([{
      type: 'tool-result',
      toolCallId: callId,
      content: [
        {
          type: 'tool-result',
          toolCallId: callId,
          content: [{ type: 'text', text: 'nested text' }],
        },
        {
          type: 'tool-result',
          toolCallId: callId,
          content: [{ type: 'image', attachment: ref }],
        },
      ],
    }])]), attachments)

    expect(context.messages).toEqual([{
      role: 'toolResult',
      toolCallId: 'nested-call',
      toolName: 'unknown',
      content: [
        { type: 'text', text: 'nested text' },
        { type: 'text', text: expect.stringContaining(`Image ${ref.attachmentId}`) as string },
        { type: 'image', data: 'AQ==', mimeType: 'image/png' },
      ],
      isError: false,
      timestamp: 0,
    }])
  })

  it('flattens nested text-only tool results and ignores other block types without storage', () => {
    const callId = CallId('nested-text')
    expect(toPiContext(request([user([{
      type: 'tool-result',
      toolCallId: callId,
      content: [
        { type: 'chart', data: 'ignored' } as unknown as ContentBlock,
        {
          type: 'tool-result',
          toolCallId: callId,
          content: [{ type: 'text', text: 'nested' }],
        },
      ],
    }])]))).toMatchObject({
      messages: [{
        role: 'toolResult',
        content: [{ type: 'text', text: 'nested' }],
      }],
    })
  })

  it('replaces the oldest images with placeholders once the request payload bound is exceeded', async () => {
    const readImageRequest = vi.fn((value: ImageAttachmentRef) => (
      Promise.resolve(requestImage(value, Uint8Array.of(1, 2, 3)))
    ))
    const store = projectionStore(readImageRequest)
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const callId = CallId('shot-call')
    // Three 3-byte images cost 4 base64 characters each (12 total); a bound of
    // 8 forces exactly the oldest one out, including one nested in a tool result.
    const context = await toPiContext(request([
      user([{
        type: 'tool-result',
        toolCallId: callId,
        content: [{ type: 'image', attachment: sized }],
      }]),
      user([{ type: 'image', attachment: sized }, { type: 'text', text: 'newer' }]),
      user([{ type: 'image', attachment: sized }]),
    ]), store, undefined, 8)

    expect(context.messages).toEqual([
      {
        role: 'toolResult',
        toolCallId: 'shot-call',
        toolName: 'unknown',
        content: [{ type: 'text', text: OFFLOADED_IMAGE_TEXT }],
        isError: false,
        timestamp: 0,
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${sized.attachmentId}`) as string },
          { type: 'image', data: 'AQID', mimeType: 'image/png' },
          { type: 'text', text: 'newer' },
        ],
        timestamp: 0,
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: expect.stringContaining(`Image ${sized.attachmentId}`) as string },
          { type: 'image', data: 'AQID', mimeType: 'image/png' },
        ],
        timestamp: 0,
      },
    ])
    expect(readImageRequest).toHaveBeenCalledTimes(1)
  })

  it('does not prepare an old image removed by the conservative request projection', async () => {
    const old = { ...ref, attachmentId: AttachmentId(`sha256:${'c'.repeat(64)}`), bytes: 3 }
    const recent = { ...ref, attachmentId: AttachmentId(`sha256:${'d'.repeat(64)}`), bytes: 3 }
    const readImageRequest = vi.fn((value: ImageAttachmentRef) => {
      if (value.attachmentId === old.attachmentId) throw new Error('old image must not be read')
      return Promise.resolve(requestImage(value, Uint8Array.of(1, 2, 3)))
    })

    const context = await toPiContext(request([user([
      { type: 'image', attachment: old },
      { type: 'image', attachment: recent },
    ])]), projectionStore(readImageRequest), undefined, 4)

    expect(context.messages[0]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: OFFLOADED_IMAGE_TEXT },
        { type: 'text', text: expect.stringContaining(String(recent.attachmentId)) as string },
        { type: 'image' },
      ],
    })
    expect(readImageRequest).toHaveBeenCalledTimes(1)
    expect(readImageRequest.mock.calls[0]?.[0]).toEqual(recent)
  })

  it('keeps every image at exactly the payload bound and drops all of them when even the newest cannot fit', async () => {
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const exact = await toPiContext(request([
      user([{ type: 'image', attachment: sized }]),
      user([{ type: 'image', attachment: sized }]),
    ]), attachments, undefined, 8)
    expect(exact.messages).toEqual([
      {
        role: 'user',
        content: [expect.objectContaining({ type: 'text' }), expect.objectContaining({ type: 'image' })],
        timestamp: 0,
      },
      {
        role: 'user',
        content: [expect.objectContaining({ type: 'text' }), expect.objectContaining({ type: 'image' })],
        timestamp: 0,
      },
    ])

    const readImageRequest = vi.fn((value: ImageAttachmentRef) => (
      Promise.resolve(requestImage(value, new Uint8Array(300)))
    ))
    const store = projectionStore(readImageRequest)
    const oversized = await toPiContext(request([
      user([{ type: 'image', attachment: { ...ref, bytes: 300 } }]),
    ]), store, undefined, 8)
    // All-text content collapses to the string form; the placeholder still reaches the model.
    expect(oversized.messages).toEqual([
      { role: 'user', content: OFFLOADED_IMAGE_TEXT, timestamp: 0 },
    ])
    expect(readImageRequest).not.toHaveBeenCalled()
  })

  it('offloads repeated image-block occurrences by position rather than shared object identity', async () => {
    const sized: ImageAttachmentRef = { ...ref, bytes: 3 }
    const shared: ContentBlock = { type: 'image', attachment: sized }
    const readImageRequest = vi.fn((value: ImageAttachmentRef) => (
      Promise.resolve(requestImage(value, Uint8Array.of(1, 2, 3)))
    ))
    const store = projectionStore(readImageRequest)
    const aliased = await toPiContext(request([user([shared, shared])]), store, undefined, 4)
    const replayed = await toPiContext(request([user([
      { type: 'image', attachment: { ...sized } },
      { type: 'image', attachment: { ...sized } },
    ])]), store, undefined, 4)

    const expected = [{
      role: 'user',
      content: [
        { type: 'text', text: OFFLOADED_IMAGE_TEXT },
        { type: 'text', text: expect.stringContaining(`Image ${sized.attachmentId}`) as string },
        { type: 'image', data: 'AQID', mimeType: 'image/png' },
      ],
      timestamp: 0,
    }]
    expect(aliased.messages).toEqual(expected)
    expect(replayed.messages).toEqual(expected)
    expect(readImageRequest).toHaveBeenCalledTimes(2)
  })

  it('keeps empty text-only users while separating result-only messages', () => {
    const callId = CallId('unknown-call')
    expect(toPiContext(request([
      user([]),
      history('assistant', [
        { type: 'text', text: 'answer' },
        { type: 'tool-call', id: CallId('other-call'), name: 'lookup', arguments: '{}' },
      ]),
      user([{
        type: 'tool-result',
        toolCallId: callId,
        content: [{ type: 'text', text: 'result' }],
      }]),
    ]))).toMatchObject({
      messages: [
        { role: 'user', content: '' },
        { role: 'assistant' },
        { role: 'toolResult', toolName: 'unknown' },
      ],
    })
  })

  it('handles in-history system and assistant messages explicitly on the image path', async () => {
    for (const role of ['system', 'assistant'] as const) {
      const readImageRequest = vi.fn()
      const store = projectionStore(readImageRequest)
      await expect(toPiContext(request([
        history(role, [{ type: 'image', attachment: ref }]),
      ]), store, undefined, 1)).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
      expect(readImageRequest).not.toHaveBeenCalled()
    }

    await expect(toPiContext(request([
      history('system', [{ type: 'text', text: 'history system' }]),
      history('assistant', [{ type: 'text', text: 'answer' }]),
      user([{ type: 'text', text: 'plain' }]),
    ]), attachments)).resolves.toMatchObject({
      messages: [
        { role: 'user', content: 'history system' },
        { role: 'assistant' },
        { role: 'user', content: 'plain' },
      ],
    })

    expect(() => toPiAssistant(
      history('assistant', [{ type: 'image', attachment: ref }]),
    )).toThrow(/assistant image output/)
  })

  it('does not silently remove a newly submitted human image when the route is undersized', async () => {
    const current = createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: { ...ref, bytes: 300 } }],
    })
    const readImageRequest = vi.fn()
    await expect(toPiContext(request([current]), projectionStore(readImageRequest), undefined, 8))
      .rejects.toMatchObject({
        code: 'UNSUPPORTED_CONTENT',
        message: expect.stringContaining('No image analysis was performed') as unknown,
      })
    expect(readImageRequest).not.toHaveBeenCalled()
  })

  it('retains the current human image while older visual history is compacted', async () => {
    const old = { ...ref, attachmentId: AttachmentId(`sha256:${'c'.repeat(64)}`), bytes: 3 }
    const recent = { ...ref, attachmentId: AttachmentId(`sha256:${'d'.repeat(64)}`), bytes: 3 }
    const current = createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: recent }],
    })
    const context = await toPiContext(request([
      user([{ type: 'image', attachment: old }]), current,
    ]), projectionStore(async value => requestImage(value, Uint8Array.of(1, 2, 3))), undefined, 4)
    expect(context.messages[0]?.content).toBe(OFFLOADED_IMAGE_TEXT)
    expect(context.messages[1]?.content).toEqual([
      expect.objectContaining({ type: 'text' }), expect.objectContaining({ type: 'image' }),
    ])
  })

  it('also detects current-image loss after exact request encoding', async () => {
    const current = createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'image', attachment: ref }],
    })
    const store = projectionStore(async value => requestImage(value, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9)))
    await expect(toPiContext(request([current]), store, undefined, 8))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  })

})


describe('Phoenix Local agent discovery context', () => {
  it('keeps the current user task, gateway and complete tool pair while projecting old chat', () => {
    const old = createUserMessage({ content: [{ type: 'text', text: 'old '.repeat(20_000) }], source: { kind: 'user' } })
    const task = createUserMessage({ content: [{ type: 'text', text: 'Edit two spreadsheet cells' }], source: { kind: 'user' } })
    const callId = CallId('discover')
    const call = history('assistant', [{ type: 'tool-call', id: callId, name: 'tool_search', arguments: '{"query":"spreadsheet"}' }])
    const result = user([{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'Found spreadsheet_edit' }] }])
    const options: GenerateOptions = {
      ...request([old, task, call, result]), provider: 'phoenix-local', model: 'phoenix-local',
      tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }, { name: 'spreadsheet_edit', description: 'Edit cells', parameters: { type: 'object' } }],
    }
    const fitted = fitPhoenixLocalTextTurn(options, 4096, 512)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.options.messages).toEqual([task, call, result])
    expect(fitted.options.tools?.map(tool => tool.name)).toContain('tool_search')
    expect(fitted.options.tools?.map(tool => tool.name)).toContain('spreadsheet_edit')
    expect(options.messages).toHaveLength(4)
  })
})

it('fits a 16K local agent request with a large observed inventory without dropping the active request or policies', () => {
  const current = createUserMessage({ content: [{ type:'text',text:'¿Puedes revisar mi correo?' }], source: { kind:'user' } })
  const sections = [{ name:'hardness:humanos-self-model',text:'inventory '.repeat(20000) },{ name:'approval:policy',text:'External writes require approval.' }]
  const snapshot = createUserMessage({ content:[{ type:'text',text:sections.map(section => section.text).join('\n') }],source:{ kind:'plugin',plugin:'@phoenix-ai/dsh-system-prompt',form:'snapshot',sections } as never })
  const options: GenerateOptions = { provider:'phoenix-local', model:'phoenix-local', system:'Keep the user task and authorized tools.', messages:[current,snapshot], tools:[{ name:'tool_search',description:'Discover authorized tools',parameters:{ type:'object' } }] }
  const fitted = fitPhoenixLocalTextTurn(options,16384,2560)
  expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
  expect(fitted.options.messages[0]).toEqual(current)
  expect(JSON.stringify(fitted.options.messages.map(message => message.content))).toContain('External writes require approval.')
  expect(fitted.options.tools?.some(tool => tool.name === 'tool_search')).toBe(true)
  expect(snapshot.content[0]).toMatchObject({ type:'text',text:sections.map(section => section.text).join('\n') })
})

it('preserves argument names and literal JSON values when compacting tool schemas', () => {
  const message = createUserMessage({ content:[{ type:'text',text:'edit the description' }],source:{ kind:'user' } })
  const parameters = { type:'object',description:'x'.repeat(50000),properties:{ description:{ type:'string' },title:{ type:'string' },payload:{ type:'object',const:{ description:'retain this' },default:{ title:'retain this too' } } },required:['description','title'] }
  const options: GenerateOptions = { provider:'phoenix-local',model:'phoenix-local',messages:[message],tools:[{ name:'edit',description:'edit',parameters }] }
  const fitted = fitGenerateOptionsToContext(options,8192,512)
  expect(fitted.options.tools?.[0]?.parameters).toEqual({ type:'object',properties:parameters.properties,required:parameters.required })
  expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
})


describe('Phoenix Local budgeted tool replay', () => {
  it('fits a 16K turn after an evicted completed tool and keeps discovery plus the complete call/result', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: '¿Puedes usar herramientas?' }], source: { kind: 'user' } })
    const callId = CallId('already-completed')
    const call = history('assistant', [{ type: 'tool-call', id: callId, name: 'old_discovered_tool', arguments: '{}' }])
    const result = user([{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'Verified result' }] }])
    const tools = [
      { name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } },
      ...Array.from({ length: 100 }, (_, i) => ({
        name: 'inventory_' + String(i), description: 'Inventory tool', parameters: { type: 'object', properties: { value: { type: 'string', enum: Array.from({ length: 80 }, (_, n) => 'value_' + String(i) + '_' + String(n)) } } },
      })),
    ]
    const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local', system: 'Respect approvals and preserve tool results.', messages: [task, call, result], tools }
    expect(estimateGenerateOptionsTokens(options)).toBeGreaterThan(20_000)
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 2048)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.inputBudgetTokens).toBe(9728)
    expect(fitted.options.messages).toEqual([task, call, result])
    expect(fitted.options.tools?.some(tool => tool.name === 'tool_search')).toBe(true)
    expect(fitted.options.system).toBe(options.system)
    expect(options.tools).toHaveLength(101)
  })

  it('preserves text outside known large observation sections', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: '¿Puedes usar herramientas?' }], source: { kind: 'user' } })
    const observation = 'runtime '.repeat(20000)
    const text = 'Do not perform writes without approval.\n' + observation + '\nRetain this independent policy.'
    const snapshot = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot', sections: [{ name: 'hardness:reality-context', text: observation }] } as never })
    const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local', messages: [task, snapshot], tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }] }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 2048)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    const serialized = JSON.stringify(fitted.options.messages.map(message => message.content))
    expect(serialized).toContain('Do not perform writes without approval.')
    expect(serialized).toContain('Retain this independent policy.')
    expect(serialized).toContain('phoenix_reality_now')
    expect(snapshot.content[0]).toMatchObject({ type: 'text', text })
  })
})


it('keeps the latest workspace baseline and skill instructions, never their superseded copies, in a local capability turn', () => {
  const obsolete = createUserMessage({ content: [{ type: 'text', text: 'obsolete baseline '.repeat(11000) }],
    source: { kind: 'agent-instructions', form: 'instructions', baseline: true, changes: [] } as never })
  const workspace = createUserMessage({ content: [{ type: 'text', text: 'Current workspace policy: require approval.' }],
    source: { kind: 'agent-instructions', form: 'instructions', baseline: true, changes: [] } as never })
  const oldSkill = createUserMessage({ content: [{ type: 'text', text: 'old skill instructions '.repeat(3000) }],
    source: { kind: 'skill-invocation', form: 'instructions', name: 'test-skill' } as never })
  const skill = createUserMessage({ content: [{ type: 'text', text: 'Current skill instructions: verify the receipt.' }],
    source: { kind: 'skill-invocation', form: 'instructions', name: 'test-skill' } as never })
  const task = createUserMessage({ content: [{ type: 'text', text: 'que puedes usar de phoenix' }], source: { kind: 'user' } })
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local',
    system: 'Keep the user intent and authorized discovery.',
    messages: [obsolete, workspace, oldSkill, skill, task],
    tools: [{ name: 'tool_search', description: 'Discover scoped capabilities', parameters: { type: 'object' } },
      { name: 'system_runtime_inspect', description: 'Inspect runtime', parameters: { type: 'object' } }] }
  const fitted = fitPhoenixLocalTextTurn(options, 16384, 2048)
  expect(fitted.inputBudgetTokens).toBe(9728)
  expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
  expect(fitted.options.messages).toEqual([workspace, skill, task])
  expect(fitted.options.tools?.map(tool => tool.name)).toContain('tool_search')
  expect(fitted.options.tools?.map(tool => tool.name)).toContain('system_runtime_inspect')
  expect(options.messages).toHaveLength(5)
})


it.each(['old_operation','local_video_generation','image_generation'])(
  'prioritizes the newly discovered schema over an older completed %s within the local input budget', (olderTool) => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'continúa' }], source: { kind: 'user' } })
    const oldId = CallId('prior-operation')
    const discoverId = CallId('discover-next-operation')
    const priorCall = history('assistant', [{ type: 'tool-call', id: oldId, name: olderTool, arguments: '{}' }])
    const priorResult = user([{ type: 'tool-result', toolCallId: oldId, content: [{ type: 'text', text: 'Completed.' }] }])
    const discover = history('assistant', [{ type: 'tool-call', id: discoverId, name: 'tool_search', arguments: '{"names":["next_operation"]}' }])
    const receipt = user([{ type: 'tool-result', toolCallId: discoverId, content: [{ type: 'text', text: '{"enabled":true,"tools":[{"name":"next_operation","schemaDeferred":true}]}' }] }])
    const makeTool = (name: string) => ({ name, description: 'Operation', parameters: { type: 'object',
      properties: { selector: { type: 'string', enum: ['x'.repeat(5200)] } } } })
    const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local',
      system: 'p'.repeat(27000), messages: [task, priorCall, priorResult, discover, receipt],
      tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } },
        makeTool(olderTool), makeTool('next_operation')] }
    const fitted = fitPhoenixLocalTextTurn(options, 16384, 2048)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.options.tools?.map(tool => tool.name)).toEqual(['tool_search','next_operation'])
    expect(fitted.options.messages).toEqual(options.messages)
  })


it('retains fitting runtime observations and tool catalogs even below 32K', () => {
  const task = createUserMessage({ content: [{ type: 'text', text: 'Describe my runtime' }], source: { kind: 'user' } })
  const observation = 'runtime inventory '.repeat(100)
  const snapshot = createUserMessage({ content: [{ type: 'text', text: observation }],
    source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot', sections: [{ name: 'hardness:reality-context', text: observation }] } as never })
  const options: GenerateOptions = { ...request([task, snapshot]), provider: 'phoenix-local', model: 'phoenix-local',
    tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }] }
  const live = measurePhoenixLocalTextTurn(options, 77824, 512)
  expect(JSON.stringify(live.options.messages[1]?.content)).toContain('phoenix_reality_now')
  expect(live.options.messages[0]).toBe(task)
  expect(live.options.tools).toBe(options.tools)
  expect(measurePhoenixLocalTextTurn({ ...options, tools: [] }, 77824, 512).options.messages[1]).toBe(snapshot)
  const fit = fitPhoenixLocalTextTurn(options, 8192, 512)
  expect(fit.options).toBe(options)
  expect(fit.compacted).toBe(false)
})

it('projects the observed runtime and skill injection under actual context pressure while keeping authorization and discovery', () => {
  const task = createUserMessage({ content: [{ type: 'text', text: 'puedes navegar en internet?' }], source: { kind: 'user' } })
  const sections = [
    { name: 'hardness:reality-context', text: 'environment '.repeat(780) },
    { name: 'hardness:humanos-self-model', text: 'registry '.repeat(220) },
    { name: 'hardness:initiative-context', text: 'initiative '.repeat(245) },
    { name: 'windows:free-capabilities', text: 'windows '.repeat(120) },
    { name: 'approval:policy', text: 'Approval-required actions are rejected.' },
  ]
  const snapshot = createUserMessage({ content: [{ type: 'text', text: sections.map(section => section.text).join('\n') }],
    source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot', sections } as never })
  const catalog = createUserMessage({ content: [{ type: 'text', text: 'catalog '.repeat(4500) }],
    source: { kind: 'skill-catalog', form: 'catalog', entries: Array.from({ length: 70 }, (_, i) => ({ name: 'skill-' + String(i), description: 'summary' })) } as never })
  const tools = ['tool_search', 'skill_search', 'web_search'].map(name => ({ name, description: 'Authorized capability', parameters: { type: 'object' } }))
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local', system: 'Keep the user intent and authorization.', messages: [task, snapshot, catalog], tools }
  const progressive = measurePhoenixLocalTextTurn(options, 131_072, 2048)
  expect(JSON.stringify(progressive.options.messages[1]?.content)).toContain('Approval-required actions')
  expect(JSON.stringify(progressive.options.messages[2]?.content)).toContain('skill_search')
  const observation = (items: typeof sections) => createUserMessage({
    content: [{ type: 'text', text: items.map(section => section.text).join('\n\n') }],
    source: { kind: 'plugin', plugin: '@phoenix-ai/dsh-system-prompt', form: 'snapshot', sections: items } as never,
  })
  const recall = observation([...sections, { name: 'context:habit-guidance', text: 'Relevant past attempt' }])
  const second = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Next question' }] })
  const ordered = measurePhoenixLocalTextTurn({ ...options, messages: [task, recall, catalog, second] }, 131_072, 2048)
  expect(ordered.options.messages.at(-1)).toBe(second)
  expect(JSON.stringify(ordered.options.messages.at(-2)?.content)).toContain('Relevant past attempt')
  expect(JSON.stringify(ordered.options.messages[1]?.content)).not.toContain('Relevant past attempt')
  expect(JSON.stringify(ordered.options.messages[1]?.content)).toContain('Approval-required actions')
  expect(JSON.stringify(recall.content)).toContain('Relevant past attempt')
  const present = (items: typeof sections) => measurePhoenixLocalTextTurn({
    ...options, messages: [task, observation(items), catalog],
  }, 131_072, 2048).options.messages[1]?.content
  expect(present(sections.filter(item => item.name !== 'hardness:initiative-context'))).toEqual(present(sections))
  const guidance = '<phoenix_cognitive_execution>\nGround current claims.\n</phoenix_cognitive_execution>'
  const scoped = measurePhoenixLocalTextTurn({ ...options, system: String(options.system) + '\n\n' + guidance + '\n\n<first_pass_quality>\nVerify.\n</first_pass_quality>',
    messages: [snapshot, catalog, task] }, 131_072, 2048).options
  const opening = measurePhoenixLocalTextTurn({ ...options, system: String(options.system) + '\n\n' + guidance,
    messages: [task, snapshot, catalog] }, 131_072, 2048).options
  expect(opening.messages.slice(0, 2)).toEqual(scoped.messages.slice(0, 2))
  expect(opening.messages.at(-1)).toBe(task)
  expect(scoped.system).toBe(options.system)
  expect(scoped.messages.at(-1)).toBe(task)
  expect(JSON.stringify(scoped.messages.at(-2)?.content)).toContain('Ground current claims.')
  expect(progressive.options.tools).toBe(tools)
  expect(progressive.options.system).toBe(options.system)
  const address = 'Team id is session-00000000-1111-2222-3333-444444444444.'
  const withTeam = measurePhoenixLocalTextTurn({ ...options, system: String(options.system) + '\n\n' + address }, 131_072, 2048)
  expect(withTeam.options.system).toBe(options.system)
  expect(JSON.stringify(withTeam.options.messages[2]?.content)).toContain(address)
  expect(withTeam.options.messages[0]).toBe(task)
  const identity = '<phoenix_human_presence>\nAssistant name: Vega\nAssistant gender presentation: feminine'
  const named = measurePhoenixLocalTextTurn({ ...options, system: identity }, 131_072, 2048)
  expect(JSON.stringify(named.options.messages[2]?.content)).toContain('Your own name is Vega')
  for (const gender of ['feminine', 'masculine', 'neutral']) {
    const request = measurePhoenixLocalTextTurn({ ...options, system: identity.replace('feminine', gender) }, 131_072, 2048)
    expect(JSON.stringify(request.options.messages[2]?.content)).toContain('Your configured gender is ' + gender)
  }
  expect(named.options.system).toBe(identity)
  const wide = fitPhoenixLocalTextTurn(options, 131_072, 2048)
  expect(wide.options).toBe(options)
  expect(wide.compacted).toBe(false)
  const medium = fitPhoenixLocalTextTurn(options, 24_576, 2048)
  expect(medium.options).toBe(options)
  expect(medium.compacted).toBe(false)
  const fitted = fitPhoenixLocalTextTurn(options, 8192, 2048)
  expect(fitted.estimatedTokens).toBeLessThan(1500)
  expect(fitted.options.tools).toEqual(tools)
  const visible = JSON.stringify(fitted.options.messages.map(message => message.content))
  expect(visible).toContain('Approval-required actions are rejected.')
  expect(visible).toContain('phoenix_reality_now')
  expect(visible).toContain('skill_search')
  expect(visible).toContain('puedes navegar en internet?')
  expect(visible).not.toContain('catalog '.repeat(100))
  expect(snapshot.content[0]).toMatchObject({ type: 'text', text: sections.map(section => section.text).join('\n') })
})

describe('Phoenix Local long active tool chain', () => {
  it('fits accumulated spilled results without dropping call pairs or changing durable messages', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'Inspect several browser pages and compare their evidence' }], source: { kind: 'user' } })
    const messages: Message[] = [task]
    const originalTexts: string[] = []
    for (let index = 0; index < 12; index++) {
      const id = CallId('browser-' + String(index))
      const original = 'page evidence '.repeat(130) + '\n\n(Omitted 70000 bytes. Full formatted result stored at: /spill/page-' + String(index) + '.txt. Use read with offset/limit.)'
      originalTexts.push(original)
      messages.push(history('assistant', [{ type: 'tool-call', id, name: 'browser_fetch', arguments: '{}' }]))
      messages.push(user([{ type: 'tool-result', toolCallId: id, content: [{ type: 'text', text: original }] }]))
    }
    const options: GenerateOptions = {
      ...request(messages), provider: 'phoenix-local', model: 'phoenix-local',
      tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }, { name: 'browser_fetch', description: 'Fetch browser page', parameters: { type: 'object' } }, { name: 'read', description: 'Read retained files', parameters: { type: 'object' } }],
    }
    const fitted = fitPhoenixLocalTextTurn(options, 8192, 2048)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.options.messages).toHaveLength(messages.length)
    expect(fitted.options.messages[0]).toBe(task)
    expect(fitted.options.tools?.map(tool => tool.name)).toContain('tool_search')
    for (let index = 0; index < 12; index++) {
      const call = fitted.options.messages[index * 2 + 1]
      const result = fitted.options.messages[index * 2 + 2]
      expect(call).toBe(messages[index * 2 + 1])
      expect(result?.content[0]).toMatchObject({ type: 'tool-result', toolCallId: CallId('browser-' + String(index)) })
      expect(JSON.stringify(result)).toContain('/spill/page-' + String(index) + '.txt')
      expect(JSON.stringify(result)).toContain('Additional preview omitted')
      expect(messages[index * 2 + 2]?.content[0]).toMatchObject({ content: [{ type: 'text', text: originalTexts[index] }] })
    }
  })

  it('keeps non-text blocks inside compacted mixed tool results', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'Compare several tool results' }], source: { kind: 'user' } })
    const messages: Message[] = [task]
    for (let index = 0; index < 8; index++) {
      const id = CallId('mixed-' + String(index))
      messages.push(history('assistant', [{ type: 'tool-call', id, name: 'browser_fetch', arguments: '{}' }]))
      messages.push(user([{ type: 'tool-result', toolCallId: id, content: [
        { type: 'text', text: 'page evidence '.repeat(200) + '\n\n(Omitted 70000 bytes. Full formatted result stored at: /spill/mixed-' + String(index) + '.txt. Use read with offset/limit.)' },
        { type: 'reasoning', text: 'retained metadata' },
      ] }]))
    }
    const fitted = fitPhoenixLocalTextTurn({
      ...request(messages), provider: 'phoenix-local', model: 'phoenix-local',
      tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }],
    }, 8192, 2048)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.options.messages).toHaveLength(messages.length)
    for (let index = 0; index < 8; index++) {
      const block = fitted.options.messages[index * 2 + 2]?.content[0]
      expect(block?.type).toBe('tool-result')
      if (block?.type !== 'tool-result') throw new Error('expected tool result')
      expect(block.content[1]).toEqual({ type: 'reasoning', text: 'retained metadata' })
      expect(JSON.stringify(block)).toContain('/spill/mixed-' + String(index) + '.txt')
    }
  })

  it('never silently clips an oversized unspilled result', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'Inspect browser evidence' }], source: { kind: 'user' } })
    const id = CallId('raw-browser')
    const call = history('assistant', [{ type: 'tool-call', id, name: 'browser_fetch', arguments: '{}' }])
    const result = user([{ type: 'tool-result', toolCallId: id, content: [{ type: 'text', text: 'unspilled evidence '.repeat(6000) }] }])
    const options: GenerateOptions = {
      ...request([task, call, result]), provider: 'phoenix-local', model: 'phoenix-local',
      tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }],
    }
    const fitted = fitPhoenixLocalTextTurn(options, 8192, 2048)
    expect(fitted.estimatedTokens).toBeGreaterThan(fitted.inputBudgetTokens)
    expect(fitted.options.messages).toContain(result)
  })
})

it('recovers relevant whole prior text turns without reviving unrelated history or tool calls', () => {
  const old = createUserMessage({ content: [{ type: 'text', text: 'irrelevant '.repeat(18_000) }], source: { kind: 'user' } })
  const previous = createUserMessage({ content: [{ type: 'text', text: 'Proyecto inventario: usa el presupuesto aprobado.' }], source: { kind: 'user' } })
  const answer = createMessage({ role: 'assistant', content: [{ type: 'text', text: 'El presupuesto del inventario es 5000.' }],
    source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
  const current = createUserMessage({ content: [{ type: 'text', text: 'Continúa el presupuesto del inventario.' }], source: { kind: 'user' } })
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local',
    messages: [old, previous, answer, current], tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }] }
  const fit = fitPhoenixLocalTextTurn(options, 4096, 512)
  expect(fit.options.messages).toEqual([previous, answer, current])
  expect(fit.options.tools?.some(tool => tool.name === 'tool_search')).toBe(true)
  expect(fit.estimatedTokens).toBeLessThanOrEqual(fit.inputBudgetTokens)
  expect(options.messages).toHaveLength(4)
})

it.each(['yo super', 'sí', '¿y tú?', 'yes'])('retains the immediate conversational exchange for short follow-ups: %s', (text) => {
  const old = createUserMessage({ content: [{ type: 'text', text: 'irrelevant '.repeat(18_000) }], source: { kind: 'user' } })
  const previous = createUserMessage({ content: [{ type: 'text', text: '¿Todo bien?' }], source: { kind: 'user' } })
  const answer = createMessage({ role: 'assistant', content: [{ type: 'text', text: 'Todo bien, gracias. ¿Y tú?' }],
    source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
  const current = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local',
    system: 'Conserva tu identidad y el idioma de la conversación.',
    messages: [old, previous, answer, current], tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }] }
  const fit = fitPhoenixLocalTextTurn(options, 4096, 512)
  expect(fit.compacted).toBe(true)
  expect(fit.options.messages).toEqual([previous, answer, current])
  expect(fit.options.system).toBe(options.system)
  expect(fit.options.tools?.some(tool => tool.name === 'tool_search')).toBe(true)
  expect(fit.estimatedTokens).toBeLessThanOrEqual(fit.inputBudgetTokens)
  expect(options.messages).toEqual([old, previous, answer, current])
})

describe('Phoenix Local calibrated admission regression', () => {
  it('uses observed token density before admitting active browser tool results', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'Compare browser evidence' }], source: { kind: 'user' } })
    const messages: Message[] = [task]
    for (let index = 0; index < 6; index++) {
      const id = CallId('calibrated-' + String(index))
      messages.push(history('assistant', [{ type: 'tool-call', id, name: 'browser_fetch', arguments: '{}' }]))
      messages.push(user([{ type: 'tool-result', toolCallId: id, content: [{ type: 'text',
        text: 'page evidence '.repeat(100) + '\n\n(Omitted 70000 bytes. Full formatted result stored at: /spill/calibrated-' + String(index) + '.txt. Use read with offset/limit.)' }] }]))
    }
    const options: GenerateOptions = {
      ...request(messages), provider: 'phoenix-local', model: 'phoenix-local',
      tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }],
    }
    const legacy = fitPhoenixLocalTextTurn(options, 8192, 2048)
    expect(legacy.compacted).toBe(false)
    const calibrated = fitPhoenixLocalTextTurn(options, 8192, 2048, 0.65)
    expect(calibrated.compacted).toBe(true)
    expect(calibrated.estimatedTokens).toBeLessThanOrEqual(calibrated.inputBudgetTokens)
    expect(calibrated.options.messages).toHaveLength(messages.length)
    expect(calibrated.options.messages[0]).toBe(task)
    expect(calibrated.options.tools?.map(tool => tool.name)).toContain('tool_search')
    expect(JSON.stringify(calibrated.options.messages)).toContain('/spill/calibrated-5.txt')
    expect(JSON.stringify(calibrated.options.messages)).toContain('Additional preview omitted')
    expect(JSON.stringify(options.messages)).not.toContain('Additional preview omitted')
  })

  it('retains backward-compatible admission when the reported ratio is invalid', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'Hello Phoenix' }], source: { kind: 'user' } })
    const options: GenerateOptions = { ...request([task]), provider: 'phoenix-local', model: 'phoenix-local' }
    const baseline = fitPhoenixLocalTextTurn(options, 8192, 2048)
    for (const ratio of [NaN, Infinity, -1, 0]) {
      expect(fitPhoenixLocalTextTurn(options, 8192, 2048, ratio)).toEqual(baseline)
    }
  })
})

describe('automatic local history paging', () => {
  const old = createUserMessage({ content: [{ type: 'text', text: 'Inventory budget is 5000. ' + 'record '.repeat(2000) }], source: { kind: 'user' } })
  const answer = createMessage({ role: 'assistant', content: [{ type: 'text', text: 'Budget recorded.' }],
    source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
  const current = createUserMessage({ content: [{ type: 'text', text: 'What was the inventory budget?' }], source: { kind: 'user' } })
  const original: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local', system: 'Always preserve permissions.',
    messages: [old, answer, current], tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }] }
  const fitted = { options: { ...original, messages: [current] }, estimatedTokens: 100, inputBudgetTokens: 1792, compacted: true }
  const receipt = (document: string) => ({ model: 'fixture', sourceSha256: createHash('sha256').update(document, 'utf8').digest('hex'),
    coveredCodeUnits: document.length, pages: [{ start: 0, end: document.length }], answer: 'Budget is 5000.' })

  it('pages only omitted text exchanges and keeps system, tools and latest human request intact', async () => {
    const analyze = vi.fn(async (document: string, question: string) => {
      expect(document).toContain('Inventory budget is 5000.')
      expect(document).not.toContain('Always preserve permissions.')
      expect(document).not.toContain('tool_search')
      expect(question).toContain('What was the inventory budget?')
      return receipt(document)
    })
    const result = await recoverPhoenixLocalVirtualHistory(original, fitted, 4096, 512, 'fixture', analyze)
    expect(analyze).toHaveBeenCalledOnce()
    expect(result.options.system).toBe(original.system)
    expect(result.options.tools).toBe(original.tools)
    expect(result.options.messages.at(-1)).toBe(current)
    expect(JSON.stringify(result.options.messages)).toContain('Budget is 5000.')
    expect(original.messages).toEqual([old, answer, current])
  })

  it('rejects partial coverage or the wrong model without admitting invented evidence', async () => {
    const partial = await recoverPhoenixLocalVirtualHistory(original, fitted, 4096, 512, 'fixture',
      async document => ({ ...receipt(document), pages: [{ start: 1, end: document.length }] }))
    expect(partial).toBe(fitted)
    const wrong = await recoverPhoenixLocalVirtualHistory(original, fitted, 4096, 512, 'fixture',
      async document => ({ ...receipt(document), model: 'other' }))
    expect(wrong).toBe(fitted)
  })
})

it('distinguishes an invalid human audio upload from a generic binary on the local path', async () => {
  const ref = fileRef({ mediaType: 'audio/wav', name: 'speech.wav', bytes: 3 })
  const message = createUserMessage({ content: [{ type: 'file', attachment: ref }], source: { kind: 'user' } })
  const store = fileStore(async value => ({ ref: value, data: Uint8Array.of(1, 2, 3) }))
  const local = await toPiContext({ ...request([message]), provider: 'phoenix-local' }, store)
  expect(JSON.stringify(local.messages)).toContain('Audio unavailable')
  const cloud = await toPiContext(request([message]), store)
  expect(JSON.stringify(cloud.messages)).toContain('Attached binary file')
})

it('uses current image and hybrid video routes even when previous answers name stale providers', async () => {
  const { withMediaRoute, mediaRoute } = await import('../src/media-routing.ts')
  const message = createUserMessage({
    content: [{ type: 'text', text: 'qué modelo de generación de video e iamage usas solo dame el nombre' }],
    source: { kind: 'user' },
  })
  const options = { ...request([message]), provider: 'phoenix-local' }
  const resolve = () => mediaRoute({
    qwenImagePreferred: () => true, qwenImageTrialStatus: () => 'archivos_presentes',
    hybridVideoAvailable: () => true, localH3Configured: () => true,
  })
  const result = withMediaRoute(options, resolve)
  expect(result.system).toContain('Qwen-Image-2.1-Turbo Q5_K_S')
  expect(result.system).toContain('MiniMax H3 híbrido FL2VA/Ref2VA INT8')
  expect(result.messages).toBe(options.messages)
  expect(withMediaRoute({ ...options, messages: [] }, resolve).system).toBe(options.system)
  expect(withMediaRoute(options, () => mediaRoute(undefined))).toBe(options)
})


it.each([
  ['local_video_generation','Haz una sola toma continua de 15 segundos con una conversación entre dos personajes'],
  ['image_generation','Crea una imagen fiel a la referencia del personaje'],
] as const)('preserves admitted %s under local context pressure before unrelated historical schemas',(name,request)=>{
  const task=createUserMessage({ content:[{ type:'text',text:request }],source:{ kind:'user' } })
  const oldId=CallId('old-irrelevant')
  const previous=createUserMessage({ content:[{ type:'text',text:'Check old data' }],source:{ kind:'user' } })
  const priorCall=history('assistant',[{ type:'tool-call',id:oldId,name:'old_operation',arguments:'{}' }])
  const priorResult=user([{ type:'tool-result',toolCallId:oldId,content:[{ type:'text',text:'Completed.' }] }])
  const makeTool=(name:string)=>({ name,description:'Operation',parameters:{ type:'object',
    properties:{ selector:{ type:'string',enum:['x'.repeat(5200)] } } } })
  const options:GenerateOptions={ provider:'phoenix-local',model:'phoenix-local',system:'p'.repeat(27000),
    messages:[previous,priorCall,priorResult,task],tools:[
      { name:'tool_search',description:'Discover authorized tools',parameters:{ type:'object' } },
      makeTool('old_operation'),makeTool(name)] }
  const fitted=fitPhoenixLocalTextTurn(options,16384,2048)
  expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
  expect(fitted.options.tools?.map(tool=>tool.name)).toEqual(['tool_search',name])
  expect(fitted.options.messages).toEqual(options.messages)
})


it('retains the complete synthetic 38744-character native video guide in real local wire measurement and pressure fitting',()=>{
  const start='<official-h3-guide>\nBEGIN_EXACT_GUIDE\n'
  const end='\nEND_EXACT_GUIDE\n</official-h3-guide>'
  const guide=start+'g'.repeat(38_744-start.length-end.length)+end
  const system='Native audio, no paid route.\n\n'+guide+'\n\nPreserve all instructions and current user intent.'
  const task=createUserMessage({
    content:[{ type:'text',text:'Haz una sola toma continua de 15 segundos con una conversación entre dos personajes' }],
    source:{ kind:'user' },
  })
  const tools=['tool_search','skill_search','local_video_generation'].map(name=>({
    name,description:'Native authorized operation',parameters:{ type:'object',properties:{ scenes:{ type:'array',items:{ type:'string' } } } },
  }))
  const options:GenerateOptions={ provider:'phoenix-local',model:'phoenix-local',system,messages:[task],tools }
  for(const fit of [fitPhoenixLocalTextTurn,measurePhoenixLocalTextTurn]){
    const sufficient=fit(options,131_072,2048,0.65)
    expect(sufficient.options.system).toBe(system)
    expect(sufficient.estimatedTokens).toBeLessThanOrEqual(sufficient.inputBudgetTokens)
    expect(sufficient.options.tools).toEqual(tools)
    const pressure=fit(options,8192,2048,0.65)
    expect(pressure.options.system).toBe(system)
    expect(toPiContext(pressure.options).systemPrompt).toBe(system)
    expect(pressure.estimatedTokens).toBeGreaterThan(pressure.inputBudgetTokens)
    expect(minimumPhoenixLocalWorkingContext(pressure.estimatedTokens,2048,8192)).toBeUndefined()
  }
  // Production uses measurement, not lossy pressure fitting: retain full
  // admitted schemas even when a larger context must be negotiated first.
  expect(measurePhoenixLocalTextTurn(options,8192,2048,0.65).options.tools).toEqual(tools)
})

describe('local digital ECG attachment projection', () => {
  const raw=JSON.stringify({ sampleRateHz:500,unit:'mV',leads:['I','II','III','aVR','aVL','aVF','V1','V2','V3','V4','V5','V6'].map(name=>({ name,samples:Array.from({ length:2500 },(_,j)=>j/1234) })) })
  const data=new TextEncoder().encode(raw)
  const attachment=fileRef({ mediaType:'application/json',name:'signal.json',bytes:data.length })
  const input=createUserMessage({ source:{ kind:'user' },content:[{ type:'file',attachment },{ type:'text',text:'Analiza este ECG digital de 12 derivaciones' }] })
  it('keeps the exact signal available to ECG-FM without projecting its samples into Qwen or inflating its context budget',async()=>{
    const opts={ ...request([input]),provider:'phoenix-local',model:'phoenix-local' }
    const ctx=await toPiContext(opts,fileStore(async value=>({ ref:value,data })))
    const body=JSON.stringify(ctx.messages)
    expect(body).toContain('local_ecg_expert')
    expect(body).not.toContain('0.0008103727714748784')
    expect(body.length).toBeLessThan(2000)
    expect(estimateGenerateOptionsTokens(opts)).toBeLessThan(1000)
    expect(input.content[0]).toEqual({ type:'file',attachment })
  })
  it('recognizes a genuine digital signal on a generic review request without hiding ordinary JSON',async()=>{
    const human=createUserMessage({ source:{ kind:'user' },content:[{ type:'file',attachment },{ type:'text',text:'Que ves aqui?' }] })
    const ctx=await toPiContext({ ...request([human]),provider:'phoenix-local' },fileStore(async value=>({ ref:value,data })))
    const body=JSON.stringify(ctx.messages)
    expect(body.includes('local_ecg_expert')).toBe(true)
    expect(body.length).toBeLessThan(2000)
  })
  it('preserves ordinary JSON and limits the expert projection to a genuine local human ECG request',async()=>{
    const json=new TextEncoder().encode('{"config":"keep this exact field"}')
    const normal=fileRef({ mediaType:'application/json',bytes:json.length,name:'settings.json' })
    const human=createUserMessage({ source:{ kind:'user' },content:[{ type:'file',attachment:normal },{ type:'text',text:'Explica el JSON' }] })
    const ctx=await toPiContext({ ...request([human]),provider:'phoenix-local' },fileStore(async value=>({ ref:value,data:json })))
    expect(JSON.stringify(ctx.messages)).toContain('keep this exact field')
    const cloud=await toPiContext(request([input]),fileStore(async value=>({ ref:value,data })))
    expect(JSON.stringify(cloud.messages)).toContain('0.0008103727714748784')
  })
})

describe('completed local PULSE report context projection',()=>{
  const photo=(hex:string,bytes:number)=>({ ...ref,attachmentId:AttachmentId('sha256:'+hex.repeat(64)),bytes,width:726,height:422 })
  const first=photo('1',134292),second=photo('2',583169)
  const report=(hex:string,bytes:number)=>fileRef({ attachmentId:AttachmentId('sha256:'+hex.repeat(64)),
    mediaType:'application/pdf',name:'informe-ecg-imagen.pdf',bytes })
  const completed=(image:ImageAttachmentRef,pdf:FileAttachmentRef,id:string,wrongSource=false,error=false)=>{
    const callId=CallId(id)
    const human=createUserMessage({ source:{ kind:'user' },content:[{ type:'image',attachment:image }] })
    const assistant=history('assistant',[{ type:'tool-call',name:'local_ecg_image_expert',id:callId,arguments:'{}' }])
    const receipt={ backend:'PULSE-7B',medicalUse:'research-support-only',specialistExecuted:true,
      sourceSha256:wrongSource?'a'.repeat(64):String(image.attachmentId).slice(7),
      reportSha256:String(pdf.attachmentId).slice(7),status:'insufficient-image-resolution' }
    const result=createUserMessage({ source:{ kind:'tool',callId },content:[{ type:'tool-result',toolCallId:callId,isError:error,content:[
      { type:'text',text:'Verified PULSE receipt: '+JSON.stringify(receipt) },{ type:'file',attachment:pdf },
    ] }] })
    return [human,assistant,result]
  }
  const local=(messages:Message[])=>({ ...request(messages),provider:'phoenix-local',model:'phoenix-local' })
  it('two completed ECG turns keep both original attachments durably but send no raster or PDF bytes to Swift',async()=>{
    const messages=[...completed(first,report('3',219976),'ecg-one'),...completed(second,report('4',676943),'ecg-two')]
    const opts=local(messages)
    const readImageRequest=vi.fn(async()=>{throw Error('completed image read')})
    const readFile=vi.fn(async()=>{throw Error('completed report read')})
    const store={ readImageRequest,readFile } as unknown as AttachmentStore
    const fitted=measurePhoenixLocalTextTurn(opts,131072,4096)
    const body=JSON.stringify(await toPiContext(fitted.options,store))
    expect(body).toContain('Verified generated PDF attached')
    expect(body).toContain('ECG image processed by the verified local PULSE expert')
    expect(body).toContain('insufficient-image-resolution')
    expect(body.length).toBeLessThan(6000)
    expect(readImageRequest).not.toHaveBeenCalled();expect(readFile).not.toHaveBeenCalled()
    expect(messages[0]?.content[0]).toMatchObject({ type:'image',attachment:first })
    expect(messages[3]?.content[0]).toMatchObject({ type:'image',attachment:second })
    expect(messages[5]?.content[0]).toMatchObject({ type:'tool-result',content:[{ type:'text' },{ type:'file' }] })
    expect(fitted.estimatedTokens).toBeLessThan(fitted.inputBudgetTokens)
  })
  it('a new untreated image remains available for visual recognition, without previous completed rasters',()=>{
    const fresh=createUserMessage({ source:{ kind:'user' },content:[{ type:'image',attachment:second }] })
    const opts=local([...completed(first,report('3',219976),'ecg-one'),fresh])
    const result=projectCompletedLocalEcg(opts)
    expect(result.messages[0]?.content[0]?.type).toBe('text')
    expect(result.messages.at(-1)?.content[0]).toMatchObject({ type:'image',attachment:second })
  })
  it('mismatched receipt, failed tool or cloud request never removes original evidence',()=>{
    const mismatched=local(completed(first,report('3',219976),'wrong',true))
    expect(projectCompletedLocalEcg(mismatched)).toBe(mismatched)
    const failed=local(completed(first,report('3',219976),'failed',false,true))
    expect(projectCompletedLocalEcg(failed)).toBe(failed)
    const cloud=request(completed(first,report('3',219976),'cloud'))
    expect(projectCompletedLocalEcg(cloud)).toBe(cloud)
  })
})

describe('completed digital PULSE report context projection',()=>{
  const input=fileRef({ attachmentId:AttachmentId('sha256:'+'1'.repeat(64)),mediaType:'application/json',name:'PTB-XL-172.json',bytes:372081 })
  const pdf=fileRef({ attachmentId:AttachmentId('sha256:'+'2'.repeat(64)),mediaType:'application/pdf',name:'informe-ecg.pdf',bytes:397636 })
  const callId=CallId('digital-ecg')
  const messages=(sourceAttachmentSha256='1'.repeat(64),reportSha256='2'.repeat(64),isError=false)=>[
    createUserMessage({ source:{ kind:'user' },content:[{ type:'file',attachment:input }] }),
    history('assistant',[{ type:'tool-call',name:'local_ecg_expert',id:callId,arguments:'{}' }]),
    createUserMessage({ source:{ kind:'tool',callId },content:[{ type:'tool-result',toolCallId:callId,isError,content:[
      { type:'text',text:'PULSE digital receipt: '+JSON.stringify({ backend:'PULSE-7B',medicalUse:'research-support-only',specialistExecuted:true,
        sourceSha256:'3'.repeat(64),sourceAttachmentSha256,reportSha256,windows:2 }) },
      { type:'file',attachment:pdf },
    ] }] }),
  ]
  const local=(items:Message[])=>({ ...request(items),provider:'phoenix-local',model:'phoenix-local' })
  it('projects the exact raw digital source and verified PDF without reading either binary again',async()=>{
    const original=messages()
    const opts=local(original)
    const readFile=vi.fn(async()=>{throw Error('completed digital source or PDF was read')})
    const projected=projectCompletedLocalEcg(opts)
    expect(projected.messages[0]?.content[0]?.type).toBe('text')
    expect(projected.messages[2]?.content[0]).toMatchObject({ type:'tool-result',content:[{ type:'text' },{ type:'text' }] })
    const fit=measurePhoenixLocalTextTurn(opts,131072,4096)
    const body=JSON.stringify(await toPiContext(fit.options,{ readFile } as unknown as AttachmentStore))
    expect(body).toContain('Verified generated PDF attached')
    expect(body).toContain('windows')
    expect(readFile).not.toHaveBeenCalled()
    expect(original[0]?.content[0]).toMatchObject({ type:'file',attachment:input })
    expect(original[2]?.content[0]).toMatchObject({ type:'tool-result',content:[{ type:'text' },{ type:'file',attachment:pdf }] })
  })
  it('does not project a mismatched raw input hash, report hash, failed receipt or cloud turn',()=>{
    for(const items of [messages('a'.repeat(64)),messages('1'.repeat(64),'b'.repeat(64)),messages('1'.repeat(64),'2'.repeat(64),true)]){
      const opts=local(items)
      expect(projectCompletedLocalEcg(opts)).toBe(opts)
    }
    const cloud=request(messages())
    expect(projectCompletedLocalEcg(cloud)).toBe(cloud)
  })
})
