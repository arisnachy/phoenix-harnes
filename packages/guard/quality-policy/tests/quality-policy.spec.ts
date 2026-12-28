import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import type { Agent } from '@phoenix-ai/dsh-agent'
import AgentLoop from '@phoenix-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@phoenix-ai/dsh-agent-loop-testkit'
import { CallId, createUserMessage, HarnessError } from '@phoenix-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@phoenix-ai/dsh-session'
import { defineContentToolFixture } from '@phoenix-ai/dsh-tools'
import * as QualityPolicy from '@phoenix-ai/dsh-quality-policy'
import { classifyQualityActivity, inferQualityDomains, inferQualitySignals, isUnfinishedResearchHandoff, isPrematureAuthorizedTaskRefusal } from '@phoenix-ai/dsh-quality-policy'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: current, status }) => {
      if (current === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}

function notices(agent: Agent): string[] {
  return [...agent.session.events]
    .filter((event): event is SessionEvent<'user/message'> =>
      event.type === 'user/message'
      && event.data.source.kind === 'plugin'
      && event.data.source.plugin === 'quality-policy')
    .map(event => event.data.content
      .map(block => block.type === 'text' ? block.text : '')
      .join(''))
}

async function harness(maxStopNudges = 1): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(QualityPolicy, maxStopNudges === 1 ? {} : { maxStopNudges })
  ctx.tools.register(defineContentToolFixture({
    name: 'write',
    description: 'write fixture',
    parameters: { path: { type: 'string', required: true } },
    async execute() { return [{ type: 'text' as const, text: 'written' }] },
  }))
  ctx.tools.register(defineContentToolFixture({
    name: 'read',
    description: 'read fixture',
    parameters: { path: { type: 'string', required: true } },
    async execute() { return [{ type: 'text' as const, text: 'read' }] },
  }))
  ctx.tools.register(defineContentToolFixture({
    name: 'verify',
    description: 'verify fixture',
    parameters: {},
    async execute() { return [{ type: 'text' as const, text: 'verified' }] },
  }))
  ctx.tools.register(defineContentToolFixture({
    name: 'probe',
    description: 'probe fixture',
    parameters: {},
    async execute() { return [{ type: 'text' as const, text: 'ok' }] },
  }))
  return ctx
}

describe('classification', () => {
  it('classifies named and shell activity', () => {
    expect(classifyQualityActivity('write', { path: 'a.ts' })).toBe('mutation')
    expect(classifyQualityActivity('verify_ci', {})).toBe('verification')
    expect(classifyQualityActivity('read', { path: 'README.md' })).toBe('inspection')
    expect(classifyQualityActivity('probe', {})).toBe('other')
    expect(classifyQualityActivity('bash', { command: 'pnpm run test' })).toBe('verification')
    expect(classifyQualityActivity('bash', { command: 'rm -rf dist' })).toBe('mutation')
    expect(classifyQualityActivity('pwsh', { command: 'Set-Content -Path a.txt -Value x' })).toBe('mutation')
    expect(classifyQualityActivity('run_code', { code: 'return 1' })).toBe('other')
    expect(classifyQualityActivity('run_code', undefined)).toBe('other')
    expect(classifyQualityActivity('mcp__GitHub__update_file', { path: 'a.ts' })).toBe('mutation')
    expect(classifyQualityActivity('github.update_file', { path: 'a.ts' })).toBe('mutation')
    expect(classifyQualityActivity('tools/verify_ci', {})).toBe('verification')
    expect(classifyQualityActivity('fs/read', { path: 'README.md' })).toBe('inspection')
    expect(classifyQualityActivity('shell:bash', { command: 'pnpm run test' })).toBe('verification')
  })

  it('infers requirement signals that need targeted evidence', () => {
    expect(inferQualitySignals('CycleError must include the exact cycle in its message')).toEqual({
      errorContract: true, scale: false, unicodeBoundary: false, zeroProgress: false, differentialOracle: false,
    })
    expect(inferQualitySignals('Support 10,000 tasks without excessive memory growth')).toEqual({
      errorContract: false, scale: true, unicodeBoundary: false, zeroProgress: false, differentialOracle: false,
    })
    expect(inferQualitySignals('regex parser must handle Unicode and zero-length matches')).toEqual({
      errorContract: false, scale: false, unicodeBoundary: true, zeroProgress: true, differentialOracle: true,
    })
    expect(inferQualitySignals('ordinary refactor')).toEqual({
      errorContract: false, scale: false, unicodeBoundary: false, zeroProgress: false, differentialOracle: false,
    })
  })

  it('detects a failed research handoff but not ordinary evidence cautions', () => {
    expect(isUnfinishedResearchHandoff('No encontré cuotas fiables. Si compartes una captura, preparo el ticket.')).toBe(true)
    expect(isUnfinishedResearchHandoff('I could not find archived odds. If you share the data, I can help.')).toBe(true)
    expect(isUnfinishedResearchHandoff('No encontré cuotas exactas. Aquí está una alternativa condicional completa.')).toBe(false)
    expect(isUnfinishedResearchHandoff('No se puede garantizar que las seis selecciones ganen.')).toBe(false)
  })

  it.each([
    ['que quieres mejorarte en verdad dime a sisnceridad', 'Hay un equilibrio entre "no puedo hacer eso" y "esto sí".'],
    ['¿Qué quieres mejorar?', 'No puedo preparar ese formulario. Sigue sin completar.'],
    ['Prepara el formulario', 'El ejemplo dice "no puedo hacer eso". Sigue sin completar.'],
  ])('leaves finished conversation alone for %s', async (text, answer) => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock-chat'], new MockAdapter([textResponse(answer), textResponse('unexpected')]))
    const agent = ctx.agentLoop.create(SessionId('chat'), { provider: 'mock-chat', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(notices(agent)).toHaveLength(0)
  })

  it('detects premature inability while allowing honest verified completion states', () => {
    expect(isPrematureAuthorizedTaskRefusal(
      'El ticket no quedó listo y no hay una apuesta confirmada. No puedo armar el cupón en la casa de apuestas, aunque tú hagas el envío final.',
    )).toBe(true)
    expect(isPrematureAuthorizedTaskRefusal('No puedo preparar ese formulario. Sigue sin completar.')).toBe(true)
    expect(isPrematureAuthorizedTaskRefusal('No hay apuesta confirmada; el cupón preparado está listo para tu revisión.')).toBe(false)
    expect(isPrematureAuthorizedTaskRefusal('No puedo asegurar que el pronóstico se cumpla.')).toBe(false)
  })

  it('infers supported domains and generic fallback', () => {
    expect(inferQualityDomains({ path: 'src/App.tsx' })).toEqual(['web', 'code'])
    expect(inferQualityDomains({ path: 'README.md' })).toEqual(['docs'])
    expect(inferQualityDomains({ path: 'data/report.csv' })).toEqual(['data'])
    expect(inferQualityDomains({ path: 'config/app.yaml' })).toEqual(['config'])
    expect(inferQualityDomains({ path: 'package.json' })).toEqual(['config'])
    expect(inferQualityDomains({ path: '.env' })).toEqual(['config'])
    expect(inferQualityDomains({ value: 1 })).toEqual(['generic'])
  })
})

describe('quality-policy evidence freshness', () => {
  it('adds one in-band mutation reminder and accepts later automated verification', async () => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      toolCallResponse('v1', 'verify', {}),
      textResponse('done'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('verified'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    const found = notices(agent)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('verification evidence is now stale')
    expect(found[0]).toContain('focused automated check')
  })

  it('preserves downstream post-execute context on a mutating call', async () => {
    const ctx = await harness()
    ctx.on('tools/post-execute', async (exec, _result, next) => {
      const downstream = await next()
      if (exec.name !== 'write' || downstream.kind === 'block') return downstream
      return {
        ...downstream,
        additionalContexts: [
          createUserMessage({
            content: [{ type: 'text', text: 'downstream context' }],
            source: { kind: 'plugin', plugin: 'test-quality' },
          }),
          ...downstream.additionalContexts ?? [],
        ],
      }
    })
    ctx.llm.registerAdapter(['mock-context'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'README.md' }),
      toolCallResponse('r1', 'read', { path: 'README.md' }),
      textResponse('done'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('context'), { provider: 'mock-context', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    const pluginMessages = [...agent.session.events]
      .filter((event): event is SessionEvent<'user/message'> => event.type === 'user/message')
    expect(pluginMessages.some((event) => {
      const source = event.data.source
      return source.kind === 'plugin' && source.plugin === 'test-quality'
    })).toBe(true)
    expect(notices(agent)).toHaveLength(1)
  })

  it('steers exactly once when code mutation reaches stop without fresh automated verification', async () => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      textResponse('premature done'),
      textResponse('final done'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('nudged'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    const found = notices(agent)
    expect(found).toHaveLength(2)
    expect(found[1]).toContain('successful mutations after its latest accepted verification')
  })

  it('does not treat inspection as sufficient for code, but it is sufficient for docs', async () => {
    const codeCtx = await harness()
    codeCtx.llm.registerAdapter(['mock-code'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      toolCallResponse('r1', 'read', { path: 'src/a.ts' }),
      textResponse('done'),
      textResponse('after nudge'),
    ]))
    const codeAgent = codeCtx.agentLoop.create(SessionId('code'), { provider: 'mock-code', model: 'mock' })
    codeAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(codeCtx, codeAgent)
    expect(notices(codeAgent)).toHaveLength(2)

    const docsCtx = await harness()
    docsCtx.llm.registerAdapter(['mock-docs'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'README.md' }),
      toolCallResponse('r1', 'read', { path: 'README.md' }),
      textResponse('done'),
    ]))
    const docsAgent = docsCtx.agentLoop.create(SessionId('docs'), { provider: 'mock-docs', model: 'mock' })
    docsAgent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(docsCtx, docsAgent)
    expect(notices(docsAgent)).toHaveLength(1)
  })

  it('uses the generic quality hint and accepts inspection when no automated domain applies', async () => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock-generic'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'artifact' }),
      toolCallResponse('r1', 'read', { path: 'artifact' }),
      textResponse('done'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('generic'), { provider: 'mock-generic', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    const found = notices(agent)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('cheapest check that proves the requested outcome')
  })

  it('invalidates evidence after a later mutation without duplicate dirty reminders', async () => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      toolCallResponse('w2', 'write', { path: 'src/b.ts' }),
      toolCallResponse('v1', 'verify', {}),
      toolCallResponse('w3', 'write', { path: 'src/c.ts' }),
      toolCallResponse('v2', 'verify', {}),
      textResponse('done'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('generations'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    expect(notices(agent).filter(text => text.includes('verification evidence is now stale'))).toHaveLength(2)
  })

  it('ignores failed mutation, blocked verification, direct calls, and unrelated tools', async () => {
    const ctx = await harness(0)
    ctx.tools.register(defineContentToolFixture({
      name: 'update_file',
      description: 'fails',
      parameters: {},
      async execute() { throw new Error('no write') },
    }))
    ctx.tools.register(defineContentToolFixture({
      name: 'check_failed',
      description: 'fails verification',
      parameters: {},
      async execute() { throw new Error('bad check') },
    }))
    const direct = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: CallId('direct'),
      name: 'write',
      arguments: { path: 'src/direct.ts' },
    })
    expect(direct.isError).toBe(false)

    let blockVerify = true
    ctx.on('tools/post-execute', async (exec, _result, next) => {
      if (exec.name === 'verify' && blockVerify) {
        blockVerify = false
        return { kind: 'block' as const, feedback: [{ type: 'text' as const, text: 'blocked' }] }
      }
      return next()
    })

    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('u1', 'update_file', {}),
      toolCallResponse('p1', 'probe', {}),
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      toolCallResponse('f1', 'check_failed', {}),
      toolCallResponse('v1', 'verify', {}),
      toolCallResponse('v2', 'verify', {}),
      textResponse('done'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('failure-cases'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    expect(notices(agent)).toHaveLength(1)
  })

  it('reports a retained H3 candidate without forcing another generation or search', async () => {
    const ctx = await harness()
    ctx.tools.register(defineContentToolFixture({
      name: 'local_video_generation', description: 'local video', parameters: {},
      async execute() { throw new HarnessError('Candidate needs review', 'PHOENIX_H3_QA_TERMINAL') },
    }))
    ctx.llm.registerAdapter(['video-held'], new MockAdapter([
      toolCallResponse('v1', 'local_video_generation', {}),
      textResponse('Shot three is preserved for review.'),
      textResponse('Unexpected retry.'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('held-shot'), { provider: 'video-held', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Genera un video local de 30 segundos con MiniMax H3' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(notices(agent)).toEqual([])
    const messages = [...agent.session.events].filter(e => e.type === 'user/message')
    expect(JSON.stringify(messages)).not.toContain('failed in the previous attempt')
    expect(JSON.stringify([...agent.session.events])).toContain('PHOENIX_H3_QA_TERMINAL')
  })

  it('nudges once on unresolved search/tool failure without a successful mutation', async () => {
    const ctx = await harness()
    ctx.tools.register(defineContentToolFixture({
      name: 'web_search',
      description: 'unavailable archived source',
      parameters: {},
      async execute() { throw new Error('archive unavailable') },
    }))
    ctx.llm.registerAdapter(['mock-recovery'], new MockAdapter([
      toolCallResponse('s1', 'web_search', {}),
      textResponse('gave up because an archive was missing'),
      textResponse('recovered with clearly marked assumptions'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('recover-search'), { provider: 'mock-recovery', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'create a simulated ticket using pregame data' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    const found = notices(agent)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('last tool attempt failed or was blocked')
    expect(found[0]).toContain('materially different')
    expect(found[0]).toContain('clearly marked assumptions')
  })

  it('does not request recovery after a failed tool is followed by a successful alternate route', async () => {
    const ctx = await harness()
    ctx.tools.register(defineContentToolFixture({
      name: 'web_search',
      description: 'unavailable source',
      parameters: {},
      async execute() { throw new Error('source missing') },
    }))
    ctx.llm.registerAdapter(['mock-alternate'], new MockAdapter([
      toolCallResponse('s1', 'web_search', {}),
      toolCallResponse('r1', 'read', { path: 'pregame-notes.md' }),
      textResponse('used another source'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('recovered-search'), { provider: 'mock-alternate', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'find archived pregame notes' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(notices(agent)).toHaveLength(0)
  })

  it('rescues a premature handoff after a technically successful but irrelevant search', async () => {
    const ctx = await harness()
    ctx.tools.register(defineContentToolFixture({
      name: 'web_search',
      description: 'returns unrelated content',
      parameters: {},
      async execute() { return [{ type: 'text' as const, text: 'generic league home page' }] },
    }))
    ctx.llm.registerAdapter(['mock-handoff'], new MockAdapter([
      toolCallResponse('s1', 'web_search', {}),
      textResponse('No encontré cuotas prepartido fiables. Si compartes una captura, preparo las seis patas.'),
      textResponse('Entrega condicional con seis selecciones y sin resultados posteriores.'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('research-handoff'), { provider: 'mock-handoff', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Crea un ticket de seis patas con datos disponibles antes de las 8:58' }],
      source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)
    const found = notices(agent)
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('That is not completion')
    expect(found[0]).toContain('conditional or hypothetical deliverable')
  })

  it('leaves a text-only task untouched when no mutation ledger exists', async () => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock-text'], new MockAdapter([textResponse('done')]))
    const agent = ctx.agentLoop.create(SessionId('text-only'), { provider: 'mock-text', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(notices(agent)).toHaveLength(0)
  })

  it('does not spend a second stop nudge on the same unchanged generation', async () => {
    const ctx = await harness(2)
    ctx.llm.registerAdapter(['mock-budget'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      textResponse('premature'),
      textResponse('after first nudge'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('budget'), { provider: 'mock-budget', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(notices(agent).filter(text => text.includes('successful mutations'))).toHaveLength(1)
  })

  it('resets task-local evidence on a new direct user prompt', async () => {
    const ctx = await harness(1)
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      textResponse('done one'),
      textResponse('after nudge one'),
      toolCallResponse('w2', 'write', { path: 'README.md' }),
      textResponse('done two'),
      textResponse('after nudge two'),
    ]))
    const agent = ctx.agentLoop.create(SessionId('reset'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)

    expect(notices(agent).filter(text => text.includes('successful mutations'))).toHaveLength(2)
  })

  it('invalid direct construction config fails loud for range and integer violations', () => {
    expect(() =>{  QualityPolicy.apply(new Context(), { maxStopNudges: -1 }) }).toThrow(/0 through 3/)
    expect(() =>{  QualityPolicy.apply(new Context(), { maxStopNudges: 4 }) }).toThrow(/0 through 3/)
    expect(() =>{  QualityPolicy.apply(new Context(), { maxStopNudges: 1.5 }) }).toThrow(/0 through 3/)
  })

  it('drops agent-local state when the owning agent is disposed', async () => {
    const ctx = await harness(0)
    ctx.llm.registerAdapter(['mock-dispose'], new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'README.md' }),
      textResponse('done'),
    ]))
    let agent!: Agent
    const fiber = await ctx.plugin(Object.assign((inner: Context) => {
      agent = inner.agentLoop.create(SessionId('dispose-state'), { provider: 'mock-dispose', model: 'mock' })
    }, { inject: ['agentLoop'] }))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    await fiber.dispose()
    await agent.whenIdle()
    expect(notices(agent)).toHaveLength(1)
  })
})

describe('inline visual delivery guard', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const payload = fence + 'generative-ui\n' + JSON.stringify({
    component: 'visual_intelligence', version: 1,
    props: { id: 'demo_table', title: 'Demo', view: 'table', columns: ['A'], rows: [[1]] },
  }) + '\n' + fence

  it('recognizes the screenshot request without classifying explanation requests', () => {
    expect(QualityPolicy.requestsInlineVisual('dame una tabla interactiva')).toBe(true)
    expect(QualityPolicy.requestsInlineVisual('dame un ejemplo usando UI inteligente con data ficticia')).toBe(true)
    expect(QualityPolicy.requestsInlineVisual('explica cómo funciona la UI inteligente')).toBe(false)
    expect(QualityPolicy.hasInlineVisualCandidate('Listo, ya tienes la UI inteligente arriba.')).toBe(false)
    expect(QualityPolicy.hasInlineVisualCandidate(payload)).toBe(true)
  })

  it('requests exactly one recovery on a prose-only inline UI response', async () => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock-visual'], new MockAdapter([
      textResponse('Listo, ya tienes la UI inteligente arriba.'),
      textResponse(payload),
    ]))
    const agent = ctx.agentLoop.create(SessionId('visual-repair'), { provider: 'mock-visual', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'dame una tabla interactiva con data ficticia' }],
      source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)
    expect(notices(agent)).toHaveLength(1)
    expect(notices(agent)[0]).toContain('No complete native UI payload')
  })

  it('does not spend a second model request on an already emitted UI', async () => {
    const ctx = await harness()
    ctx.llm.registerAdapter(['mock-visual-ok'], new MockAdapter([textResponse(payload)]))
    const agent = ctx.agentLoop.create(SessionId('visual-ok'), { provider: 'mock-visual-ok', model: 'mock' })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'dame una tabla interactiva' }],
      source: { kind: 'user' },
    }))
    await waitForIdle(ctx, agent)
    expect(notices(agent)).toHaveLength(0)
  })
})

it('separates numeric filenames from actual scale requests', () => {
  expect(inferQualitySignals('Guarda en resultado-6904.json y verifica.').scale).toBe(false)
  expect(inferQualitySignals('Lee 2026.csv y guarda en report-2026.txt').scale).toBe(false)
  expect(inferQualitySignals('Procesa 7500 filas de resultado-6904.json').scale).toBe(true)
  expect(inferQualitySignals('Benchmark report-2026.csv').scale).toBe(true)
})
