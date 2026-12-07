import { describe, expect, it, vi } from 'vitest'
import { AttachmentId, AttachmentStore, ImageVariantId } from '@phoenix-ai/dsh-attachment'
import type {
  FileAttachmentRef,
  ImageAttachmentRef,
  ImageRequestPolicy,
  RequestImageAttachment,
  StoredFileAttachment,
} from '@phoenix-ai/dsh-attachment'
import { CallId, createMessage, createUserMessage, OFFLOADED_IMAGE_TEXT } from '@phoenix-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, Message } from '@phoenix-ai/dsh-llm'
import { estimateGenerateOptionsTokens, fitGenerateOptionsToContext, fitPhoenixLocalTextTurn, resolvePhoenixLocalFilePreviewCap, toPiContext } from '../src/context.ts'
import { toPiAssistant } from '../src/replay.ts'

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
  return { readFile, readFileTextPage: AttachmentStore.prototype.readFileTextPage } as unknown as AttachmentStore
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

describe('Phoenix Local text-only small-model fallback', () => {
  const big = 'a'.repeat(400_000)
  it('prevents the pi-ai fixed 4096-token reserve from shrinking a 768-token local reply to 1', () => {
    const latest = user([{ type: 'text', text: 'hola' }])
    const options: GenerateOptions = {
      ...request([latest]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: 'Kira persona with lots of tools and instructions. '.repeat(850),
      tools: [],
    }
    // The old scaled reserve (2048 at 16K) admitted this nearly-full
    // prompt, but pi-ai subsequently kept another fixed 4096 and clamped
    // max_tokens independently, sometimes down to 1.
    const oldFit = fitGenerateOptionsToContext(options, 16_384, 768)
    expect(oldFit.compacted).toBe(false)
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 768)
    expect(fitted.compacted).toBe(true)
    expect(fitted.options.messages).toEqual([latest])
    expect(fitted.options.tools).toEqual([])
    expect(fitted.estimatedTokens).toBeLessThan(fitted.inputBudgetTokens)
    expect(fitted.inputBudgetTokens).toBe(11_008)
    expect(options.system?.length).toBeGreaterThan(30_000)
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

  it('keeps a latest text request above the optional-history cap when the local envelope still fits it', () => {
    const latest = user([{ type: 'text', text: 'z'.repeat(6_000) }])
    const options: GenerateOptions = {
      ...request([latest]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: 'Phoenix agent instructions and tool catalog. '.repeat(2_000),
      tools: [],
    }

    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 768)

    expect(fitted.compacted).toBe(true)
    expect(fitted.options.messages).toEqual([latest])
    expect(fitted.estimatedTokens).toBeGreaterThan(1_024)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
  })

  it('lets Qwen answer hola despite 100k tokens of global instructions', () => {
    const latest = user([{ type: 'text', text: 'hola' }])
    const options: GenerateOptions = {
      ...request([latest]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: big,
    }
    const normal = fitGenerateOptionsToContext(options, 4096, 256)
    expect(normal.estimatedTokens).toBeGreaterThan(100_000)
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 256)
    expect(fitted.estimatedTokens).toBeLessThan(fitted.inputBudgetTokens)
    expect(fitted.options.messages).toEqual([latest])
    expect(fitted.options.tools).toEqual([])
    expect(fitted.options.system?.length).toBeLessThan(700)
    expect(fitted.compacted).toBe(true)
    expect(options.system).toBe(big)
    expect(options.tools?.length).toBe(1)
  })

  it('leaves headroom by dropping long prior text from a small local turn', () => {
    const older = user([{ type: 'text', text: 'z'.repeat(15_000) }])
    const latest = user([{ type: 'text', text: 'hola' }])
    const options: GenerateOptions = {
      ...request([older, latest]),
      system: 'global'.repeat(50_000),
      provider: 'phoenix-local',
      model: 'phoenix-local',
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 256)
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(1_024)
    expect(fitted.options.messages).toEqual([latest])
    expect(fitted.options.tools).toEqual([])
  })

  it('retains the actual chat without injecting historical plugin notices in the lightweight view', () => {
    const previous = createUserMessage({ content: [{ type: 'text', text: 'Qué tal' }], source: { kind: 'user' } })
    const notice = user([{ type: 'text', text: 'Nota de diagnóstico anterior de otro flujo' }])
    const assistant = createMessage({ role: 'assistant', content: [{ type: 'text', text: 'Bien' }],
      source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
    const last = createUserMessage({ content: [{ type: 'text', text: 'hola' }], source: { kind: 'user' } })
    const options: GenerateOptions = {
      ...request([previous, assistant, notice, last]),
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system: big,
    }
    const fitted = fitPhoenixLocalTextTurn(options, 16_384, 256)
    expect(fitted.options.messages).toEqual([previous, assistant, last])
    expect(fitted.options.messages.at(-1)).toBe(last)
    expect(options.messages).toContain(notice)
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

  it('keeps bounded attachment estimates separate from default and binary estimates', () => {
    const text = request([user([{ type: 'file', attachment: fileRef({ bytes: 28_000 }) }])])
    const binary = request([user([{
      type: 'file', attachment: fileRef({ bytes: 28_000, name: 'report.pdf', mediaType: 'application/pdf' }),
    }])])
    const original = estimateGenerateOptionsTokens(text)
    const small = estimateGenerateOptionsTokens(text, 512)
    const large = estimateGenerateOptionsTokens(text, 4_096)
    expect(small).toBeGreaterThan(512 / 4)
    expect(large).toBeGreaterThan(small)
    expect(original).toBeGreaterThan(large)
    expect(estimateGenerateOptionsTokens(text, 512)).toBe(small)
    expect(estimateGenerateOptionsTokens(text)).toBe(original)
    expect(estimateGenerateOptionsTokens(binary, 512)).toBe(estimateGenerateOptionsTokens(binary))
    expect(estimateGenerateOptionsTokens(text, 32_768)).toBe(original)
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

  it('labels a bounded multilingual attachment preview without losing the current instruction', async () => {
    const data = new TextEncoder().encode('Café 🐦 resto importante')
    const ref = fileRef({ bytes: data.byteLength })
    const context = await toPiContext(request([user([
      { type: 'file', attachment: ref },
      { type: 'text', text: 'Indica qué parte leíste.' },
    ])]), fileStore(async value => ({ ref: value, data })), undefined, undefined, undefined, 8)
    expect(context.messages).toEqual([{
      role: 'user',
      content: expect.stringContaining('Café \n[file preview: bytes [0, 6) of ' + data.byteLength + '; remaining bytes not included]\nIndica qué parte leíste.'),
      timestamp: 0,
    }])
    expect(JSON.stringify(context.messages)).not.toContain('resto importante')
  })

  it('gives local attachment paging an exact cursor and current upload index only when offered', async () => {
    const data = new TextEncoder().encode('Café 🐦 resto importante')
    const older = fileRef({ bytes: data.byteLength, name: 'old.txt', attachmentId: AttachmentId('sha256:' + 'e'.repeat(64)) })
    const binary = fileRef({ bytes: 3, name: 'cover.bin', mediaType: 'application/octet-stream', attachmentId: AttachmentId('sha256:' + 'd'.repeat(64)) })
    const latest = fileRef({ bytes: data.byteLength })
    const human = (content: ContentBlock[]) => createUserMessage({ content, source: { kind: 'user' } })
    const input = request([human([{ type: 'file', attachment: older }]), human([
      { type: 'file', attachment: binary }, { type: 'file', attachment: latest },
      { type: 'text', text: 'Lee completos los apuntes y cita dónde lo encontraste.' },
    ])])
    const store = fileStore(async ref => ({ ref, data: ref.attachmentId === binary.attachmentId ? Uint8Array.of(0, 1, 2) : data }))
    const paging = { name: 'read_attachment_page', description: 'Get page', parameters: { type: 'object' } }
    const run = (provider: string, enabled: boolean) => toPiContext({
      ...input, provider, tools: enabled ? [paging] : [],
    }, store, undefined, undefined, undefined, 8)
    const local = await run('phoenix-local', true)
    expect(local.messages[0]?.content).not.toContain('read_attachment_page')
    expect(local.messages[1]?.content).toContain('read_attachment_page({"fileIndex":2,"offset":6})')
    expect(local.messages[1]?.content).not.toContain('resto importante')
    expect(JSON.stringify((await run('phoenix-local', false)).messages)).not.toContain('read_attachment_page')
    expect(JSON.stringify((await run('openai', true)).messages)).not.toContain('read_attachment_page')
  })

  it('streams an object once only when all aliases use the bounded local text projection', async () => {
    const data = new TextEncoder().encode('Café 🐦 texto de prueba')
    const original = fileRef({ bytes: data.byteLength, name: 'first.txt' })
    const namedAgain = { ...original, name: 'second.txt' }
    const binaryAlias = { ...original, name: 'copy.bin', mediaType: 'application/octet-stream' }
    const readFile = vi.fn(async (ref: FileAttachmentRef) => ({ ref, data }))
    const store = fileStore(readFile)
    const readPage = vi.spyOn(store, 'readFileTextPage')
    const project = (provider: string, refs: readonly FileAttachmentRef[]) => toPiContext({
      ...request([createUserMessage({ source: { kind: 'user' }, content: refs.map(attachment => ({ type: 'file', attachment })) })]),
      provider,
    }, store, undefined, undefined, undefined, 8)

    const streamed = await project('phoenix-local', [original, namedAgain])
    expect(streamed.messages[0]?.content).toContain('first.txt')
    expect(streamed.messages[0]?.content).toContain('second.txt')
    expect(streamed.messages[0]?.content).not.toContain('texto de prueba')
    // This test mounts the abstract fallback, so one verified full read
    // supplies the mocked page. Local disk streaming is pinned by loopback.
    expect(readPage).toHaveBeenCalledExactlyOnceWith(namedAgain, 0, 8, undefined)
    expect(readFile).toHaveBeenCalledTimes(1)

    readPage.mockClear()
    readFile.mockClear()
    const mixed = await project('phoenix-local', [original, binaryAlias])
    expect(mixed.messages[0]?.content).toContain('Attached file "first.txt"')
    expect(mixed.messages[0]?.content).toContain('Attached file "copy.bin"')
    expect(mixed.messages[0]?.content).toContain('binary preview')
    expect(readPage).not.toHaveBeenCalled()
    expect(readFile).toHaveBeenCalledExactlyOnceWith(binaryAlias, undefined)

    readFile.mockClear()
    await project('openai', [original])
    expect(readPage).not.toHaveBeenCalled()
    expect(readFile).toHaveBeenCalledExactlyOnceWith(original, undefined)
  })

  it('limits parallel local file scans and preserves request order', async () => {
    const data = new TextEncoder().encode('Synthetic reference text')
    const refs = [1, 2, 3, 4, 5, 6].map(index => fileRef({
      name: `page-${index}.txt`, bytes: data.byteLength,
      attachmentId: AttachmentId('sha256:' + String(index).repeat(64)),
    }))
    const go = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let active = 0
    let highWater = 0
    const store = fileStore(async ref => ({ ref, data }))
    const read = vi.spyOn(store, 'readFileTextPage').mockImplementation(async ref => {
      highWater = Math.max(highWater, ++active)
      if (highWater === 2) started.resolve()
      await go.promise
      active--
      return { text: 'Syntheti', startByte: 0, endByte: 8, totalBytes: ref.bytes, nextByte: 8 }
    })
    const result = toPiContext({
      ...request([createUserMessage({ source: { kind: 'user' }, content: refs.map(attachment => ({ type: 'file', attachment })) })]),
      provider: 'phoenix-local',
    }, store, undefined, undefined, undefined, 8)
    await started.promise
    go.resolve()
    const content = (await result).messages[0]?.content
    expect(highWater).toBe(2)
    expect(read).toHaveBeenCalledTimes(refs.length)
    if (typeof content !== 'string') throw new Error('Expected plain text')
    expect(Array.from(content.matchAll(/page-\d+\.txt/gu), match => match[0])).toEqual(refs.map(ref => ref.name))
  })

  it('cancels a sibling local scan and leaves the rest unread after an integrity error', async () => {
    const data = new TextEncoder().encode('Synthetic reference text')
    const refs = [1, 2, 3, 4].map(index => fileRef({
      name: `page-${index}.txt`, bytes: data.byteLength,
      attachmentId: AttachmentId('sha256:' + String(index).repeat(64)),
    }))
    const fail = Promise.withResolvers<never>()
    const peerStarted = Promise.withResolvers<AbortSignal | undefined>()
    const released = Promise.withResolvers<void>()
    const store = fileStore(async ref => ({ ref, data }))
    const read = vi.spyOn(store, 'readFileTextPage').mockImplementation(async (ref, _offset, _max, signal) => {
      if (ref.name === 'page-1.txt') return fail.promise
      if (ref.name === 'page-2.txt') {
        peerStarted.resolve(signal)
        await Promise.race([released.promise, new Promise<void>(resolve => {
          if (signal?.aborted) resolve()
          else signal?.addEventListener('abort', () => resolve(), { once: true })
        })])
      }
      return { text: 'Syntheti', startByte: 0, endByte: 8, totalBytes: ref.bytes, nextByte: 8 }
    })
    const running = toPiContext({
      ...request([createUserMessage({ source: { kind: 'user' }, content: refs.map(attachment => ({ type: 'file', attachment })) })]),
      provider: 'phoenix-local',
    }, store, undefined, undefined, undefined, 8)
    try {
      const siblingSignal = await peerStarted.promise
      const badObject = new Error('Synthetic integrity check failed')
      fail.reject(badObject)
      await expect(running).rejects.toBe(badObject)
      expect(siblingSignal?.aborted).toBe(true)
      expect(read).toHaveBeenCalledTimes(2)
    } finally {
      released.resolve()
    }
  })

  it('propagates caller cancellation to active local scans without starting the next file', async () => {
    const refs = [1, 2, 3].map(index => fileRef({
      name: `cancel-${index}.txt`, bytes: 20,
      attachmentId: AttachmentId('sha256:' + String(index).repeat(64)),
    }))
    const controller = new AbortController()
    const began = Promise.withResolvers<void>()
    const scopeSignals: AbortSignal[] = []
    const store = fileStore(async () => { throw new Error('Unexpected full read') })
    const read = vi.spyOn(store, 'readFileTextPage').mockImplementation((_ref, _offset, _max, signal) => {
      if (signal === undefined) return Promise.reject(new Error('Missing scan cancellation scope'))
      scopeSignals.push(signal)
      if (scopeSignals.length === 2) began.resolve()
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          try { signal.throwIfAborted() } catch (error: unknown) { reject(error) }
        }, { once: true })
      })
    })
    const running = toPiContext({
      ...request([createUserMessage({ source: { kind: 'user' }, content: refs.map(attachment => ({ type: 'file', attachment })) })]),
      provider: 'phoenix-local', signal: controller.signal,
    }, store, undefined, undefined, undefined, 8)
    await began.promise
    const abort = new Error('Synthetic caller cancellation')
    controller.abort(abort)
    await expect(running).rejects.toBe(abort)
    expect(scopeSignals.map(signal => signal.aborted)).toEqual([true, true])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('does not render a local preview with a foreign size or nonadvancing cursor', async () => {
    const data = new TextEncoder().encode('Longer synthetic attachment')
    const ref = fileRef({ bytes: data.byteLength })
    const store = fileStore(async attachment => ({ ref: attachment, data }))
    const page = vi.spyOn(store, 'readFileTextPage')
    const generate = () => toPiContext({
      ...request([createUserMessage({ source: { kind: 'user' }, content: [{ type: 'file', attachment: ref }] })]),
      provider: 'phoenix-local',
    }, store, undefined, undefined, undefined, 8)
    for (const result of [
      { text: '', startByte: 0, endByte: 0, totalBytes: ref.bytes, nextByte: 0 },
      { text: 'safe', startByte: 0, endByte: 4, totalBytes: ref.bytes + 1, nextByte: 4 },
    ]) {
      page.mockResolvedValueOnce(result)
      await expect(generate()).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    }
  })

  it('does not apply local opaque binary accounting or prefixing to cloud or document projections', async () => {
    const data = new Uint8Array(5_000)
    data.set(new TextEncoder().encode('PRINTABLE_CLOUD_SUFFIX'), 4_970)
    const opaque = fileRef({ bytes: data.byteLength, name: 'sample.BIN', mediaType: 'application/octet-stream' })
    const document = fileRef({ bytes: data.byteLength, name: 'sample.pdf', mediaType: 'application/pdf' })
    const input = (attachment: FileAttachmentRef, provider: string) => ({
      ...request([createUserMessage({ source: { kind: 'user' }, content: [{ type: 'file', attachment }] })]),
      provider,
    })
    const local = input(opaque, 'phoenix-local')
    // Reuse the same block objects to catch cross-provider cached estimates.
    const cloud = { ...local, provider: 'openai' }
    expect(estimateGenerateOptionsTokens(local, 512)).toBeLessThan(estimateGenerateOptionsTokens(cloud, 512))
    expect(estimateGenerateOptionsTokens(cloud, 512)).toBe(estimateGenerateOptionsTokens(cloud))
    const pdf = input(document, 'phoenix-local')
    expect(estimateGenerateOptionsTokens(pdf, 512)).toBe(estimateGenerateOptionsTokens(pdf))
    const store = fileStore(async ref => ({ ref, data }))
    const project = async (options: GenerateOptions) =>
      (await toPiContext(options, store, undefined, undefined, undefined, 512)).messages[0]?.content
    expect(await project(local)).toContain('remaining bytes not inspected')
    expect(await project(local)).not.toContain('PRINTABLE_CLOUD_SUFFIX')
    expect(await project(cloud)).toContain('PRINTABLE_CLOUD_SUFFIX')
    expect(await project(pdf)).toContain('PRINTABLE_CLOUD_SUFFIX')
  })

  it('leaves room for long previews after accounting for small text files and ignores binary size', () => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'file', attachment: fileRef({ bytes: 5_000, name: 'long.txt' }) },
      { type: 'file', attachment: fileRef({ bytes: 80, name: 'short.txt' }) },
      { type: 'file', attachment: fileRef({ bytes: 5_000, name: 'other.txt' }) },
      { type: 'file', attachment: fileRef({ bytes: 8_000, name: 'cover.bin', mediaType: 'application/octet-stream' }) },
    ] })
    expect(resolvePhoenixLocalFilePreviewCap([message], 4_096, 4_096)).toBe(216)
    expect(resolvePhoenixLocalFilePreviewCap([message], 4_096, 64)).toBe(64)
    expect(resolvePhoenixLocalFilePreviewCap([], 16_384, 4_096)).toBe(2_048)
    expect(resolvePhoenixLocalFilePreviewCap([message], 1, 4_096)).toBe(4)
  })

  it('reserves cursor space for the active local upload without inflating historical or cloud requests', () => {
    const attach = createUserMessage({ content: [{ type: 'file', attachment: fileRef({ bytes: 200 }) }], source: { kind: 'user' } })
    const followup = createUserMessage({ content: [{ type: 'text', text: 'New objective' }], source: { kind: 'user' } })
    const estimate = (provider: string, messages: Message[]) => estimateGenerateOptionsTokens({ ...request(messages), provider }, 64)
    expect(estimate('phoenix-local', [attach])).toBeGreaterThan(estimate('openai', [attach]))
    expect(estimate('phoenix-local', [attach, followup])).toBe(estimate('openai', [attach, followup]))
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
        message: expect.stringContaining('No image analysis was performed'),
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
        name: 'inventory_' + i, description: 'Inventory tool', parameters: { type: 'object', properties: { value: { type: 'string', enum: Array.from({ length: 80 }, (_, n) => 'value_' + i + '_' + n) } } },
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


it('keeps freshly loaded skill instructions and the active tool result under local pressure', () => {
  const skill = (text: string, name = 'inventory-skill') => createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'skill-invocation', form: 'instructions', name } as never,
  })
  const older = skill('Superseded inventory instructions. '.repeat(12_000))
  const other = skill('Keep this independent inventory policy.', 'inventory-policy')
  const task = createUserMessage({
    content: [{ type: 'text', text: 'Read the current inventory count and cite the result.' }], source: { kind: 'user' },
  })
  const current = skill('Use the current inventory receipt.')
  const id = CallId('current-inventory')
  const call = history('assistant', [{ type: 'tool-call', id, name: 'inventory_read', arguments: '{}' }])
  const result = user([{ type: 'tool-result', toolCallId: id, content: [{ type: 'text', text: 'Inventory count: 12.' }] }])
  const options: GenerateOptions = {
    ...request([older, other, task, current, call, result]),
    provider: 'phoenix-local', model: 'phoenix-local',
    tools: [{ name: 'tool_search', description: 'Discover authorized tools.', parameters: { type: 'object' } }],
  }
  const fit = fitPhoenixLocalTextTurn(options, 8192, 1024)
  expect(fit.estimatedTokens).toBeLessThanOrEqual(fit.inputBudgetTokens)
  expect(fit.options.messages).toEqual([other, task, current, call, result])
  expect(fit.options.tools?.map(tool => tool.name)).toContain('tool_search')
  expect(options.messages).toEqual([older, other, task, current, call, result])
})

it.each([
  { name: 'no later search' },
  { name: 'no matches', later: { enabled: true, selected: 0, tools: [] } },
  { name: 'an exact-name requirement', later: { enabled: true, selected: 0, tools: [{ name: 'old_operation', requiresExact: true }] } },
  { name: 'a failed search', later: { enabled: true, selected: 1, tools: [{ name: 'old_operation' }] }, failed: true },
])('keeps the last successful discovery under local context pressure after $name', (scenario) => {
  const task = createUserMessage({ content: [{ type: 'text', text: 'continúa' }], source: { kind: 'user' } })
  const oldId = CallId('prior-operation')
  const discoverId = CallId('discover-next-operation')
  const priorCall = history('assistant', [{ type: 'tool-call', id: oldId, name: 'old_operation', arguments: '{}' }])
  const priorResult = user([{ type: 'tool-result', toolCallId: oldId, content: [{ type: 'text', text: 'Completed.' }] }])
  const discover = history('assistant', [{ type: 'tool-call', id: discoverId, name: 'tool_search', arguments: '{"names":["next_operation"]}' }])
  const receipt = user([{ type: 'tool-result', toolCallId: discoverId, content: [{ type: 'text', text: '{"enabled":true,"tools":[{"name":"next_operation","schemaDeferred":true}]}' }] }])
  const followupId = CallId('search-again')
  const later = scenario.later === undefined ? [] : [
    history('assistant', [{ type: 'tool-call', id: followupId, name: 'tool_search', arguments: '{"query":"alternative"}' }]),
    user([{ type: 'tool-result', toolCallId: followupId,
      content: [{ type: 'text', text: JSON.stringify(scenario.later) }], isError: scenario.failed === true }]),
  ]
  const makeTool = (name: string) => ({ name, description: 'Operation', parameters: { type: 'object',
    properties: { selector: { type: 'string', enum: ['x'.repeat(5200)] } } } })
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local',
    system: 'p'.repeat(27000), messages: [task, priorCall, priorResult, discover, receipt, ...later],
    tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } },
      makeTool('old_operation'), makeTool('next_operation')] }
  const fitted = fitPhoenixLocalTextTurn(options, 16384, 2048)
  expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
  expect(fitted.options.tools?.map(tool => tool.name)).toEqual(['tool_search','next_operation'])
  expect(fitted.options.messages).toEqual(options.messages)
})


it('projects the observed runtime and skill injection before admission while keeping authorization and discovery', () => {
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
  const catalog = createUserMessage({ content: [{ type: 'text', text: 'catalog '.repeat(2100) }],
    source: { kind: 'skill-catalog', form: 'catalog', entries: Array.from({ length: 70 }, (_, i) => ({ name: 'skill-' + i, description: 'summary' })) } as never })
  const tools = ['tool_search', 'skill_search', 'web_search'].map(name => ({ name, description: 'Authorized capability', parameters: { type: 'object' } }))
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local', system: 'Keep the user intent and authorization.', messages: [task, snapshot, catalog], tools }
  const wide = fitPhoenixLocalTextTurn(options, 131_072, 2048)
  expect(wide.options).toBe(options)
  expect(wide.compacted).toBe(false)
  const fitted = fitPhoenixLocalTextTurn(options, 16384, 2048)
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
      const id = CallId('browser-' + index)
      const original = 'page evidence '.repeat(130) + '\n\n(Omitted 70000 bytes. Full formatted result stored at: /spill/page-' + index + '.txt. Use read with offset/limit.)'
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
      expect(result?.content[0]).toMatchObject({ type: 'tool-result', toolCallId: CallId('browser-' + index) })
      expect(JSON.stringify(result)).toContain('/spill/page-' + index + '.txt')
      expect(JSON.stringify(result)).toContain('Additional preview omitted')
      expect(messages[index * 2 + 2]?.content[0]).toMatchObject({ content: [{ type: 'text', text: originalTexts[index] }] })
    }
  })

  it('keeps non-text blocks inside compacted mixed tool results', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'Compare several tool results' }], source: { kind: 'user' } })
    const messages: Message[] = [task]
    for (let index = 0; index < 8; index++) {
      const id = CallId('mixed-' + index)
      messages.push(history('assistant', [{ type: 'tool-call', id, name: 'browser_fetch', arguments: '{}' }]))
      messages.push(user([{ type: 'tool-result', toolCallId: id, content: [
        { type: 'text', text: 'page evidence '.repeat(200) + '\n\n(Omitted 70000 bytes. Full formatted result stored at: /spill/mixed-' + index + '.txt. Use read with offset/limit.)' },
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
      expect(JSON.stringify(block)).toContain('/spill/mixed-' + index + '.txt')
    }
  })

  it.each([false, true])('preserves active evidence after the tool menu closes under pressure (oversized evidence: %s)', (oversized) => {
    const old = createUserMessage({
      content: [{ type: 'text', text: 'obsolete unrelated discussion '.repeat(8_000) }],
      source: { kind: 'user' },
    })
    const instruction = history('system', [{ type: 'text', text: 'Report actual evidence; do not run more tools.' }])
    const task = createUserMessage({
      content: [{ type: 'text', text: 'Summarize the current inventory result.' }],
      source: { kind: 'user' },
    })
    const id = CallId('closed-menu-lookup')
    const call = history('assistant', [{ type: 'tool-call', id, name: 'inventory_lookup', arguments: '{}' }])
    const result = user([{
      type: 'tool-result',
      toolCallId: id,
      content: [{ type: 'text', text: oversized ? 'unspilled evidence '.repeat(4_000) : 'Inventory count: 42.' }],
    }])
    const system = 'Keep relevant policy and evidence.'
    const options: GenerateOptions = {
      provider: 'phoenix-local',
      model: 'phoenix-local',
      system,
      tools: [],
      messages: [instruction, old, task, call, result],
    }
    const fitted = fitPhoenixLocalTextTurn(options, 4_096, 512)
    expect(fitted.estimatedTokens <= fitted.inputBudgetTokens).toBe(!oversized)
    expect(fitted.options.system).toBe(system)
    expect(fitted.options.messages).toEqual([instruction, task, call, result])
    expect(fitted.options.tools).toEqual([])
    expect(options.messages).toEqual([instruction, old, task, call, result])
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

it('recovers relevant decisions from the beginning and middle of long trimmed history', () => {
  const ask = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  const answer = (text: string) => createMessage({ role: 'assistant', content: [{ type: 'text', text }],
    source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
  const first = [ask('Proyecto inventario: presupuesto aprobado.'), answer('El presupuesto aprobado es 5000.')]
  const middle = [ask('Proyecto inventario: entrega confirmada.'), answer('La entrega confirmada es el viernes.')]
  const filler = Array.from({ length: 620 }, (_, index) => ask('anotación secundaria ' + index + ' ' + 'z'.repeat(400)))
  const current = ask('Para el proyecto inventario, combina presupuesto aprobado y entrega confirmada con el dato de hoy: hay dos equipos.')
  const messages = [...first, ...filler.slice(0, 310), ...middle, ...filler.slice(310), current]
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local', messages,
    tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }] }
  const fit = fitPhoenixLocalTextTurn(options, 4096, 512)
  expect(fit.options.messages).toEqual([...first, ...middle, current])
  expect(fit.estimatedTokens).toBeLessThanOrEqual(fit.inputBudgetTokens)
  expect(options.messages).toHaveLength(625)
})

it('recovers relevant long-history facts and keeps policy in a local text turn without tools', () => {
  const ask = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  const old = ask('Proyecto inventario: presupuesto aprobado.')
  const answer = createMessage({ role: 'assistant', content: [{ type: 'text', text: 'El presupuesto aprobado es 5000.' }],
    source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
  const filler = Array.from({ length: 80 }, (_, index) => ask('anotación secundaria ' + index + ' ' + 'z'.repeat(400)))
  const current = ask('Para el proyecto inventario, recupera el presupuesto aprobado.')
  const policy = 'Answer only from verified project records.'
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local',
    system: policy, tools: [], messages: [old, answer, ...filler, current] }
  const fit = fitPhoenixLocalTextTurn(options, 4096, 512)
  expect(fit.options.system).toBe(policy)
  expect(fit.options.messages).toEqual([old, answer, current])
  expect(fit.options.tools).toEqual([])
  expect(fit.estimatedTokens).toBeLessThanOrEqual(fit.inputBudgetTokens)
  expect(options.messages).toHaveLength(83)
})

describe('Phoenix Local calibrated admission regression', () => {
  it('uses observed token density before admitting active browser tool results', () => {
    const task = createUserMessage({ content: [{ type: 'text', text: 'Compare browser evidence' }], source: { kind: 'user' } })
    const messages: Message[] = [task]
    for (let index = 0; index < 6; index++) {
      const id = CallId('calibrated-' + index)
      messages.push(history('assistant', [{ type: 'tool-call', id, name: 'browser_fetch', arguments: '{}' }]))
      messages.push(user([{ type: 'tool-result', toolCallId: id, content: [{ type: 'text',
        text: 'page evidence '.repeat(100) + '\n\n(Omitted 70000 bytes. Full formatted result stored at: /spill/calibrated-' + index + '.txt. Use read with offset/limit.)' }] }]))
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

describe('Phoenix Local scheduled work context', () => {
  it.each([false, true])('keeps a pressured scheduled objective and policy without an offered tool (prior result: %s)', (withResult) => {
    const old = createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Unrelated conversation. '.repeat(16_000) }],
    })
    const policy = history('system', [{ type: 'text', text: 'Report only verified results. Never contact third parties.' }])
    const mission = createUserMessage({
      source: { kind: 'plugin', plugin: 'hardness-adapters', form: 'notice', summary: 'Scheduled task: Inventory report' },
      content: [{ type: 'text', text: 'Summarize the inventory evidence already collected.' }],
    })
    const callId = CallId('report-inventory-read')
    const suffix = withResult ? [
      history('assistant', [{ type: 'tool-call', id: callId, name: 'inventory_read', arguments: '{}' }]),
      user([{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'Inventory count: 12.' }] }]),
    ] : []
    const system = 'Keep valid task constraints. Do not switch to cloud.'
    const options: GenerateOptions = {
      provider: 'phoenix-local', model: 'phoenix-local', system, tools: [], messages: [policy, old, mission, ...suffix],
    }

    const fitted = fitPhoenixLocalTextTurn(options, 8192, 1024)

    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.options.messages).toEqual([policy, mission, ...suffix])
    expect(fitted.options.system).toBe(system)
    expect(fitted.options.tools).toEqual([])
    expect(options.messages).toEqual([policy, old, mission, ...suffix])
  })

  it.each([
    ['Scheduled task: Weekly inventory', 'user'],
    ['Condition met: Inventory threshold', 'notice'],
  ] as const)('anchors a pressured request to %s while retaining its active tool exchange', (summary, priorKind) => {
    const obsolete = createUserMessage({
      source: priorKind === 'user' ? { kind: 'user' } : { kind: 'plugin', plugin: 'test', form: 'notice', summary: 'Old unrelated notice' },
      content: [{ type: 'text', text: 'unrelated discussion '.repeat(24_000) }],
    })
    const mission = createUserMessage({
      source: { kind: 'plugin', plugin: 'hardness-adapters', form: 'notice', summary },
      content: [{ type: 'text', text: 'Continue the inventory watch and verify the current item count.' }],
    })
    const callId = CallId('inventory-lookup')
    const call = history('assistant', [{ type: 'tool-call', id: callId, name: 'inventory_lookup', arguments: '{}' }])
    const result = user([{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'Inventory count: 12.' }] }])
    const options: GenerateOptions = {
      provider: 'phoenix-local', model: 'phoenix-local', messages: [obsolete, mission, call, result],
      tools: [{ name: 'tool_search', description: 'Discover authorized tools', parameters: { type: 'object' } }],
    }

    const fitted = fitPhoenixLocalTextTurn(options, 8192, 1024)

    expect(fitted.estimatedTokens).toBeLessThanOrEqual(fitted.inputBudgetTokens)
    expect(fitted.options.messages).toEqual([mission, call, result])
    expect(fitted.options.tools?.map(tool => tool.name)).toContain('tool_search')
    expect(options.messages).toEqual([obsolete, mission, call, result])
  })
})

it.each([false, true])('recovers the exact PR reference without pulling a different ticket (tool gateway: %s)', (gateway) => {
  const ask = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  const answer = (text: string) => createMessage({ role: 'assistant', content: [{ type: 'text', text }],
    source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
  const wanted = [ask('PR #2439: deja la validación lista.'), answer('La cobertura del candidato sigue pendiente.')]
  const wrong = [ask('PR #24390: deja la validación lista.'), answer('El candidato fue fusionado.')]
  const fillers = Array.from({ length: 620 }, (_, i) => ask('nota independiente ' + i + ' ' + 'z'.repeat(400)))
  const current = ask('¿Y el PR #2439?')
  const original = [...wanted, ...wrong, ...fillers, current]
  const fit = fitPhoenixLocalTextTurn({ provider: 'phoenix-local', model: 'phoenix-local', messages: original,
    ...(gateway ? { tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }] } : {}),
  }, 4096, 512)
  expect(fit.options.messages.filter(message => !fillers.includes(message))).toEqual([...wanted, current])
  expect(fit.estimatedTokens).toBeLessThanOrEqual(fit.inputBudgetTokens)
  expect(original).toHaveLength(625)
})

it.each([
  { count: 720, insertion: 183 },
  { count: 1_440, insertion: 1_080 },
])('recovers a relevant local decision at index $insertion of $count prior notes', ({ count, insertion }) => {
  const ask = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
  const previous = ask('Proyecto Aurora: ¿qué sucursal recibirá el inventario aprobado?')
  const answer = createMessage({ role: 'assistant', content: [{ type: 'text', text: 'El inventario aprobado se recibirá en la sucursal Norte.' }],
    source: { kind: 'model', provider: 'phoenix-local', model: 'phoenix-local' } })
  const filler = Array.from({ length: count }, (_, index) => ask('nota secundaria ' + index + ' ' + 'z'.repeat(400)))
  const current = ask('Recuérdame la sucursal del inventario aprobado del proyecto Aurora.')
  const messages = [...filler.slice(0, insertion), previous, answer, ...filler.slice(insertion), current]
  const options: GenerateOptions = { provider: 'phoenix-local', model: 'phoenix-local', messages,
    tools: [{ name: 'tool_search', description: 'Discover tools', parameters: { type: 'object' } }] }
  const fit = fitPhoenixLocalTextTurn(options, 4096, 512)
  expect(fit.options.messages).toEqual([previous, answer, current])
  expect(fit.estimatedTokens).toBeLessThanOrEqual(fit.inputBudgetTokens)
  expect(options.messages).toHaveLength(count + 3)
})
