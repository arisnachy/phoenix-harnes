import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import { CallId } from '@phoenix-ai/dsh-llm'
import AgentRegistry, { type Agent } from '@phoenix-ai/dsh-agent'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import UserQuestionService, { type AskUserQuestionRequest } from '@phoenix-ai/dsh-user-questions'
import * as toolAskUser from '@phoenix-ai/dsh-tool-ask-user'

const testToolSignal = new AbortController().signal

interface OptionSchemaShape {
  properties: {
    questions: {
      items: {
        properties: {
          options: {
            items: {
              properties: Record<string, { type: string }>
            }
          }
        } & Record<string, unknown>
      }
    }
  }
}

async function setup() {
  const ctx = new Context()
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(toolAskUser)
  return ctx
}

function stubAgent(id: string, delegationDepth = 0): Agent {
  const agentId = id as Agent['id']
  return {
    id: agentId,
    session: { id: agentId, header: { delegationDepth } },
  } as unknown as Agent
}

describe('ask_user_question tool', () => {
  it('registers a model-facing tool schema', async () => {
    const ctx = await setup()
    const schema = ctx.tools.schemas().find(tool => tool.name === 'ask_user_question')

    expect(schema).toMatchObject({
      name: 'ask_user_question',
      parameters: {
        type: 'object',
        properties: {
          questions: { type: 'array' },
        },
        required: ['questions'],
      },
    })
    const parameters = schema?.parameters as unknown as OptionSchemaShape
    expect(parameters.properties.questions.items.properties).toMatchObject({
      id: { type: 'string' },
      question: { type: 'string' },
      header: { type: 'string' },
      options: { type: 'array' },
      multi_select: { type: 'boolean' },
    })
    expect(parameters.properties.questions.items.properties.options.items.properties).toMatchObject({
      label: { type: 'string' },
      description: { type: 'string' },
    })
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('value')
    expect(parameters.properties.questions.items.properties.options.items.properties).toHaveProperty('recommended')
    expect(parameters.properties.questions.items.properties.options.items.properties).not.toHaveProperty('preview')
  })

  it('forwards an attested image option ID on the model-facing tool without changing the answer label', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({ async ask(request) {
      seen.push(request)
      return { answers: [{ id: 'q', selected: ['Concept A'] }] }
    } })
    const attachmentId = 'sha256:' + 'a'.repeat(64)
    const own = stubAgent('image-owner')
    Object.assign(own.session, { surface: { nodes: [0] }, events: [{
      type: 'user/message', data: { source: { kind: 'user' }, content: [{
        type: 'image', attachment: { attachmentId, mediaType: 'image/png', bytes: 1024, width: 64, height: 64 },
      }] },
    }] })
    ctx.agents.enter(own, undefined)
    const question = { id: 'q', question: 'Which concept?', options: [
      { label: 'Concept A', visual: { kind: 'image', attachmentId, caption: 'Design A' } }, { label: 'Concept B' },
    ] }
    try {
      const result = await ctx.tools.execute({
        signal: testToolSignal, callId: CallId('ask-image'), name: 'ask_user_question',
        arguments: { questions: [question] }, agent: own,
      })
      expect(result.isError).toBe(false)
      expect(seen[0]?.questions).toEqual([question])
      expect(result.value).toEqual({ answers: [{ id: 'q', selected: ['Concept A'] }] })
    } finally { await ctx.fiber.dispose() }
  })
  it('asks the registered user-questions provider and projects structured answers to text', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'pkg', selected: ['pnpm'] }] }
      },
    })

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-1'),
      name: 'ask_user_question',
      arguments: {
        questions: [{
          id: 'pkg',
          question: 'Which package manager should I use?',
          options: [{ label: 'pnpm', description: 'Use pnpm workspaces.' }],
        }],
      },
    })

    expect(result).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: '{"answers":[{"id":"pkg","selected":["pnpm"]}]}' }],
    })
    expect(seen).toMatchObject([{
      questions: [{
        id: 'pkg',
        question: 'Which package manager should I use?',
        options: [{ label: 'pnpm', description: 'Use pnpm workspaces.' }],
      }],
    }])
  })

  it('forwards bounded context and tradeoffs to the native question renderer without changing answer labels', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'layout', selected: ['Editorial'] }] }
      },
    })
    const question = {
      id: 'layout', question: 'Which design should the report use?',
      detail: 'Two layouts are ready. **Editorial** includes a cover; Compact saves two pages.',
      options: [{ label: 'Editorial', description: 'Cover and figures.', recommended: true }, { label: 'Compact', description: 'Shorter report.' }],
    }
    const result = await ctx.tools.execute({
      signal: testToolSignal, callId: CallId('ask-contextual'), name: 'ask_user_question',
      arguments: { questions: [question] },
    })
    expect(result.isError).toBe(false)
    expect(seen[0]?.questions[0]).toMatchObject(question)
    expect(result.value).toEqual({ answers: [{ id: 'layout', selected: ['Editorial'] }] })
    const invalid = await ctx.tools.execute({
      signal: testToolSignal, callId: CallId('ask-context-oversize'), name: 'ask_user_question',
      arguments: { questions: [{ ...question, detail: 'x'.repeat(2001) }] },
    })
    expect(invalid.isError).toBe(true)
    expect(seen).toHaveLength(1)
    await ctx.fiber.dispose()
  })
  it.each([
    { text: 'Pregúntame cuál elijo y espera mi decisión.', requireHuman: true, flag: undefined },
    { text: 'Wait for my choice.', requireHuman: true, flag: false },
    { text: 'Espera hasta que te confirme.', requireHuman: true, flag: undefined },
    { text: 'No esperes mi respuesta; elige la opción segura.', requireHuman: false, flag: undefined },
    { text: 'Choose a style.', requireHuman: true, flag: true },
    { text: 'Choose a style.', requireHuman: false, flag: undefined },
  ])('honors explicit human wait wording: $text', async ({ text, requireHuman, flag }) => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({ async ask(request) {
      seen.push(request)
      return { answers: [{ id: 'style', selected: ['B'] }] }
    } })
    const own = stubAgent('ask-wait')
    ctx.agents.enter(own, undefined)
    Object.assign(own.session, { events: [
      { type: 'turn/start', data: {} },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } },
      { type: 'user/message', data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: 'Choose a default.' }] } },
    ] })
    const result = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('ask-wait'), name: 'ask_user_question', agent: own,
      arguments: { questions: [{ id: 'style', question: 'Choose', ...flag === undefined ? {} : { require_human: flag }, options: [{ label: 'A', recommended: true }, { label: 'B' }] }] },
    })
    expect(result.isError).toBe(false)
    if (requireHuman) {
      expect(seen[0]?.questions[0]).toMatchObject({ requireHuman: true })
      expect(seen[0]?.deadline).toBeUndefined()
    } else {
      expect(seen[0]?.questions[0]?.requireHuman).toBeUndefined()
      expect(seen[0]?.deadline).toBeDefined()
    }
    await ctx.fiber.dispose()
  })

  it('forwards sensitive questions to the existing ASK provider', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'clinical', selected: [] }], automatic: true }
      },
    })
    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-clinical'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'clinical', question: '¿Dolor?', sensitive: true }] },
    })
    expect(seen[0]?.questions[0]).toMatchObject({ sensitive: true })
    expect(result).toMatchObject({ isError: false, value: { automatic: true, answers: [{ selected: [] }] } })
  })

  it('passes recommended option labels through without adding schema fields', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'pkg', selected: ['pnpm (Recommended)'] }] }
      },
    })

    await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-recommended'),
      name: 'ask_user_question',
      arguments: {
        questions: [{
          id: 'pkg',
          question: 'Which package manager should I use?',
          options: [
            { label: 'pnpm (Recommended)' },
            { label: 'npm' },
          ],
        }],
      },
    })

    expect(seen[0]?.questions[0]?.options).toEqual([
      { label: 'pnpm (Recommended)' },
      { label: 'npm' },
    ])
  })

  it('preserves the automatic-decision marker without turning it into completion', async () => {
    const ctx = await setup()
    ctx.userQuestions.registerProvider({
      async ask() {
        return { answers: [{ id: 'mode', selected: ['Safe'] }], automatic: true }
      },
    })

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-automatic'),
      name: 'ask_user_question',
      arguments: {
        questions: [{ id: 'mode', question: 'Which mode?', options: [{ label: 'Safe' }] }],
      },
    })

    expect(result).toMatchObject({
      isError: false,
      value: { answers: [{ id: 'mode', selected: ['Safe'] }], automatic: true },
    })
    if (result.isError) throw new Error('expected ask_user_question success')
    expect(result.concludesTurn).toBeUndefined()
  })

  it('projects custom answers and multi-select choices', async () => {
    const ctx = await setup()
    ctx.userQuestions.registerProvider({
      async ask() {
        return {
          answers: [
            { id: 'targets', selected: ['tests', 'docs'], custom: 'release notes' },
            { id: 'labels-only', selected: ['tests'] },
            { id: 'notes', selected: [], custom: 'ship today' },
          ],
        }
      },
    })

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-multi'),
      name: 'ask_user_question',
      arguments: {
        questions: [
          {
            id: 'targets',
            question: 'What should I update?',
            options: [{ label: 'tests' }, { label: 'docs' }],
            multi_select: true,
          },
          {
            id: 'labels-only',
            question: 'Which labels should I keep?',
            options: [{ label: 'tests' }, { label: 'docs' }],
            multi_select: true,
          },
          { id: 'notes', question: 'Any note?' },
        ],
      },
    })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected ask_user_question success')
    expect(result.value).toEqual({
      answers: [
        { id: 'targets', selected: ['tests', 'docs'], custom: 'release notes' },
        { id: 'labels-only', selected: ['tests'] },
        { id: 'notes', selected: [], custom: 'ship today' },
      ],
    })
    expect(result.content).toEqual([{
      type: 'text',
      text: '{"answers":[{"id":"targets","selected":["tests","docs"],"custom":"release notes"},{"id":"labels-only","selected":["tests"]},{"id":"notes","selected":[],"custom":"ship today"}]}',
    }])
  })

  it('passes the tool abort signal to the user-questions request', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const controller = new AbortController()

    await ctx.tools.execute({
      callId: CallId('ask-2'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      signal: controller.signal,
    })

    expect(seen[0]?.signal).toBe(controller.signal)
  })

  it('passes optional header and a resumed runtime root through to the user-questions request', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const agent = stubAgent('resumed-root', 1)
    ctx.agents.enter(agent, undefined)

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-3'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', header: 'Confirm', question: 'Continue?' }] },
      agent,
    })

    expect(result.content).toEqual([{ type: 'text', text: '{"answers":[{"id":"continue","selected":["ok"]}]}' }])
    expect(seen[0]).toMatchObject({ questions: [{ id: 'continue', header: 'Confirm', question: 'Continue?' }], agent })
  })

  it('returns structured user-questions errors through tool execution', async () => {
    const ctx = await setup()

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-no-provider'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
    })

    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'UserQuestionError', code: 'NO_PROVIDER' } },
    })
  })

  it('rejects a live runtime-owned agent with a structured DELEGATED_CALLER error', async () => {
    const ctx = await setup()
    const seen: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({
      async ask(request) {
        seen.push(request)
        return { answers: [{ id: 'continue', selected: ['ok'] }] }
      },
    })
    const root = stubAgent('root', 0)
    const child = stubAgent('child', 0)
    ctx.agents.enter(root, undefined)
    ctx.agents.enter(child, root)

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-delegated'),
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'continue', question: 'Continue?' }] },
      agent: child,
    })

    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'UserQuestionError', code: 'DELEGATED_CALLER' } },
      content: [{
        type: 'text',
        text: "Error: human interaction is unavailable while the calling agent is owned by another live agent; include the unresolved question or decision in the child agent's final result",
      }],
    })
    expect(seen).toHaveLength(0)
  })

  it('returns a structured error for empty question batches', async () => {
    const ctx = await setup()

    const result = await ctx.tools.execute({
      signal: testToolSignal,
      callId: CallId('ask-empty'),
      name: 'ask_user_question',
      arguments: { questions: [] },
    })

    expect(result).toMatchObject({
      isError: true,
      error: { info: { name: 'UserQuestionError', code: 'EMPTY_QUESTIONS' } },
    })
  })

  it('unregisters the tool when its plugin fiber is disposed', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(UserQuestionService)
    const fiber = await ctx.plugin(toolAskUser)
    expect(ctx.tools.get('ask_user_question')).toBeDefined()

    await fiber.dispose()

    expect(ctx.tools.get('ask_user_question')).toBeUndefined()
  })
})

it('forwards bounded native palette and comparison metadata without changing selected labels', async () => {
  const ctx = await setup()
  const seen: AskUserQuestionRequest[] = []
  ctx.userQuestions.registerProvider({ async ask(request) {
    seen.push(request)
    return { answers: [{ id: 'design', selected: ['Editorial'] }] }
  } })
  const question = {
    id: 'design', question: 'Choose a report design.',
    options: [
      { label: 'Editorial', visual: { kind: 'palette', colors: ['#B45B39', '#F8F7F4', '#263D2E'], caption: 'Warm palette' } },
      { label: 'Compact', visual: { kind: 'comparison', metrics: [{ label: 'Pages', value: '3' }, { label: 'Layout', value: 'Dense' }] } },
    ],
  }
  const result = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('visual-choice'),
    name: 'ask_user_question', arguments: { questions: [question] } })
  expect(result.isError).toBe(false)
  expect(seen[0]?.questions).toEqual([question])
  expect(result.content).toEqual([{ type: 'text', text: '{"answers":[{"id":"design","selected":["Editorial"]}]}' }])
})

it('does not present an option visual containing a remote URL or CSS payload', async () => {
  const ctx = await setup()
  const calls: AskUserQuestionRequest[] = []
  ctx.userQuestions.registerProvider({ async ask(request) {
    calls.push(request)
    return { answers: [] }
  } })
  const result = await ctx.tools.execute({ signal: testToolSignal, callId: CallId('invalid-visual'),
    name: 'ask_user_question', arguments: { questions: [{ id: 'q', question: 'Choose',
      options: [{ label: 'Unsafe', visual: { kind: 'palette', colors: ['url(https://example.invalid/x)', '#FFFFFF'] } }],
    }] } })
  expect(result.isError).toBe(true)
  expect(calls).toHaveLength(0)
})
