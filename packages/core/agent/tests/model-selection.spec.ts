import { describe, expect, it } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { Session, SessionId } from '@phoenix-ai/dsh-session'
import {
  agentEvents,
  defaultExecutionHandoff,
  installModelSelection,
  isKiraCodexAutoLead,
  latestModelSelectionPreference,
  persistModelSelectionPreference,
  isContextualConversationFastPathText,
  isConversationalFastPathText,
  isPhoenixAutoQuickTurn,
  isBriefTeamDemonstration,
  fenixCodingQualityBrief,
  isPhoenixAutoBoundedImplementation,
  jevSelectedModelId,
  PHOENIX_CODEX_AUTO_MODEL,
  type Agent,
  type ModelSelectionRef,
} from '../src/index.ts'
import { ReasoningEffortId, createUserMessage, type LlmCallConfig } from '@phoenix-ai/dsh-llm'

describe('FÉNIX coding acceptance quality', () => {
  const depsolve = [
    'Construye en Python 3.11 un módulo depsolve con semver y dependencias.',
    'Elige versiones compatibles y minimiza el número de paquetes.',
    'Rendimiento: 60 paquetes por 10 versiones, incluidos casos sin solución en pocos segundos.',
    'Entregables: depsolve.py, test_depsolve.py con pytest, README.md con supuestos y trade-offs.',
    'Cierra con un reporte final, limitaciones e iteraciones.',
  ].join(' ')
  it('requires an actual Sol plan for a performance-constrained algorithm', () => {
    expect(isPhoenixAutoBoundedImplementation(depsolve)).toBe(false)
    const brief = fenixCodingQualityBrief(depsolve)
    expect(brief).toContain('conflicting objectives')
    expect(brief).toContain('unsatisfiable cases')
    expect(brief).toContain('README')
    expect(brief).toContain('mutations')
    expect(brief).toContain('iterations/tool activity')
  })

  it('does not add acceptance overhead to chat and unrelated tasks', () => {
    expect(fenixCodingQualityBrief('Hola, ¿cómo estás?')).toBeUndefined()
    expect(fenixCodingQualityBrief('Explica cómo funciona un algoritmo, sin escribir archivos.')).toBeUndefined()
    expect(fenixCodingQualityBrief('Crea una imagen de un pelícano en bicicleta.')).toBeUndefined()
  })

  it('injects a targeted brief into both Sol and Luna without adding a model call', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: depsolve }] } },
    ]
    const agent = { options: {}, session: { events, append: (type: string, data: unknown) => { events.push({ type, data }) } } } as unknown as Agent
    ctx.agent = agent
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    try {
      const first = await ctx.systemPrompt.assemble()
      expect(first.sections.find(section => section.name === 'phoenix:auto-visible-handoff')?.text)
        .toContain('unsatisfiable cases')
      events.push({ type: 'step/start', data: { turn: 1, step: 1 } })
      const second = await ctx.systemPrompt.assemble()
      expect(second.sections.find(section => section.name === 'phoenix:auto-visible-handoff')?.text)
        .toContain('README')
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 1, signal: new AbortController().signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({ model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('high') })
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 2, signal: new AbortController().signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe('installModelSelection()', () => {
  it('never spends another automatic turn recovering an explicitly closed Team mission', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Haz una prueba rápida con el equipo.' }] } },
      { type: 'tool/result', data: { turn: 1, step: 2, error: { code: 'TEAM_MISSION_CLOSED' },
        message: { content: [{ type: 'text', text: 'Kira already closed this Team mission.' }] } } },
      { type: 'assistant/message', data: { turn: 1, step: 2,
        message: { source: { model: 'gpt-6-luna' },
          content: [{ type: 'text', text: 'Voy a probar otra manera.' }] } } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events },
      steer: (value: unknown) => { steered.push(value) } } as unknown as Agent
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', {
        turn: 1, signal: new AbortController().signal,
      })
      expect(steered).toEqual([])
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('keeps Luna Max for both simple and technical Team questions in automatic mode', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: {
        kind: 'team-message', purpose: 'question', messageId: 'format-1',
      }, content: [{ type: 'text',
        text: 'Eclipse → Kira: ¿Qué formato prefieres para el resultado: una frase o dos viñetas?' }] } },
    ]
    const agent = { session: { events }, options: {} } as unknown as Agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 1, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }))).resolves.toMatchObject({
        model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max'),
      })
      events.push(
        { type: 'turn/start', data: { turn: 2 } },
        { type: 'user/message', data: { source: {
          kind: 'team-message', purpose: 'question', messageId: 'architecture-1',
        }, content: [{ type: 'text',
          text: 'Eclipse: ¿Cómo resolvemos la arquitectura de seguridad y la implementación?' }] } },
      )
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 2, step: 1, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }))).resolves.toMatchObject({
        model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max'),
      })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('resumes Kira on Luna after Sol handles a Team blocker without a human turn', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'read', description: 'verify repair', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: {
        source: { kind: 'team-message', purpose: 'blocker', messageId: 'peer-blocker-one' },
        content: [{ type: 'text', text: 'Orión no encuentra solución; necesita estrategia.' }],
      } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, steer: (value: unknown) => { steered.push(value) } } as unknown as Agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 1, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({ model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('low') })
      events.push({ type: 'assistant/message', data: { turn: 1, step: 1,
        message: { source: { model: 'gpt-6.2-sol' },
          content: [{ type: 'text', text: 'Estrategia alternativa: inspeccionar la causa y corregirla.' }] },
      } })
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      expect(steered).toHaveLength(1)
      expect(JSON.stringify(steered[0])).toContain('Resume the SAME unfinished mission')
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 2, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })
  it('returns Sol to Luna in a goal-authorized survey round with no new human message', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'browser_fill', description: 'enter approved values', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'goal/change', data: { operation: 'create', goal: { id: 'survey-1', phase: 'active' } } },
      { type: 'turn/start', data: { turn: 7 } },
      { type: 'user/message', data: {
        source: { kind: 'goal', goalId: 'survey-1', revision: 1, round: 5 },
        content: [{ type: 'text', text: 'Continue the same survey objective.' }],
      } },
      { type: 'assistant/message', data: { turn: 7, step: 3,
        message: { source: { provider: 'openai-codex', model: 'gpt-6.2-sol' },
          content: [{ type: 'text', text: '3TB is confirmed. I will now enter the association and finish the remaining fields.' }] },
      } },
    ]
    const steered: unknown[] = []
    const agent = {
      session: {
        events,
        append: (type: string, data: unknown) => { events.push({ type, data }) },
      }, options: {},
      steer: (message: unknown) => { steered.push(message) },
    } as unknown as Agent
    ctx.agent = agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 7, signal })
      expect(steered).toHaveLength(1)
      expect(JSON.stringify(steered[0])).toContain('Resume the SAME unfinished mission')
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 7, signal })
      expect(steered).toHaveLength(1)
      events.push({ type: 'step/start', data: { turn: 7, step: 3 } })
      const assembly = await ctx.systemPrompt.assemble()
      expect(assembly.tools.map(tool => tool.name)).toContain('browser_fill')
      await expect(agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 7, step: 4, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' })))
        .resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('restores only a persisted Phoenix Auto model when the live selector is temporarily blank', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'browser_fill', description: 'continue existing form', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = { current: undefined, assembled: undefined }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'agent/model-selection', data: {
        selection: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, source: 'default',
      } },
      { type: 'goal/change', data: { operation: 'create', goal: { id: 'survey-1', phase: 'active' } } },
      { type: 'turn/start', data: { turn: 7 } },
      { type: 'user/message', data: { source: {
        kind: 'goal', goalId: 'survey-1', revision: 1, round: 5,
      }, content: [{ type: 'text', text: 'Continue.' }] } },
      { type: 'assistant/message', data: { turn: 7, step: 3,
        message: { source: { model: 'gpt-6.2-sol' }, content: [
          { type: 'text', text: 'I will now finish the remaining ratings.' },
        ] } },
      },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, options: {},
      steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    ctx.agent = agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 7, signal })
      expect(steered).toHaveLength(1)
      events.push({ type: 'step/start', data: { turn: 7, step: 3 } })
      await ctx.systemPrompt.assemble()
      await expect(agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 7, step: 4, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' })))
        .resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
      expect(selection.current).toBeUndefined()
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('rehydrates Kira Max Luna selection but never an unrelated explicit Sol route', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = { current: undefined, assembled: undefined }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'agent/model-selection', data: {
        selection: { provider: 'openai-codex', model: 'gpt-6-luna' }, source: 'default',
      } },
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Repara el navegador.' }] } },
    ]
    const agent = { session: { header: { agentPreset: 'kira-max' }, events }, options: {} } as unknown as Agent
    ctx.agent = agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await expect(agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 1, step: 1, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' })))
        .resolves.toMatchObject({ model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('low') })
      events.push({ type: 'agent/model-selection', data: {
        selection: { provider: 'openai-codex', model: 'gpt-6.2-sol' }, source: 'explicit',
      } })
      await ctx.systemPrompt.assemble()
      // Stale assembly may retain an earlier route, but a new assembly must
      // honor the latest persisted explicit selection if the selector is empty.
      const actual = await agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 1, step: 2, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' }))
      expect(actual.model).not.toBe('gpt-6-luna')
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('does not reanimate a completed or cleared goal after Sol finishes', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'browser_fill', description: 'enter fields', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'goal/change', data: { operation: 'complete', goal: { id: 'survey-1', phase: 'complete' } } },
      { type: 'turn/start', data: { turn: 7 } },
      { type: 'user/message', data: {
        source: { kind: 'goal', goalId: 'survey-1', revision: 1, round: 5 },
        content: [{ type: 'text', text: 'Continue.' }],
      } },
      { type: 'assistant/message', data: { turn: 7, step: 3,
        message: { source: { model: 'gpt-6.2-sol' }, content: [
          { type: 'text', text: 'I will now fill the form.' },
        ] } },
      },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 7, signal: new AbortController().signal })
      expect(steered).toHaveLength(0)
      events.unshift({ type: 'goal/change', data: { operation: 'clear' } })
      events[0] = { type: 'goal/change', data: { operation: 'clear' } }
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 7, signal: new AbortController().signal })
      expect(steered).toHaveLength(0)
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('never restarts Sol planning inside a Team child or other explicit model', () => {
    const root = { session: { header: { agentPreset: 'kira-max' } } }
    const child = { session: { header: { agentPreset: 'kira-max', origin: 'subagent' } } }
    const auto = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }
    const luna = { provider: 'openai-codex', model: 'gpt-6-luna' }
    expect(isKiraCodexAutoLead(luna, root)).toBe(true)
    expect(isKiraCodexAutoLead(auto, child)).toBe(false)
    expect(isKiraCodexAutoLead(luna, child)).toBe(false)
    expect(isKiraCodexAutoLead({ provider: 'deepseek', model: 'deepseek-v4-pro' }, root)).toBe(false)
    expect(isKiraCodexAutoLead({ provider: 'openai-codex', model: 'gpt-6.2-sol' }, root)).toBe(false)
  })

  it('permits four strategy rescues on distinct fresh execution failures and rejects stale retries', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Repara la arquitectura compleja e integra el servicio.' }] } },
    ]
    const agent = { session: { events }, options: {} } as unknown as Agent
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    const signal = new AbortController().signal
    const modelAt = async (step: number): Promise<string> => {
      const result = await agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }))
      return result.model
    }
    try {
      expect(await modelAt(1)).toBe('gpt-6.2-sol')
      for (let index = 0; index < 4; index += 1) {
        const step = 3 + index * 2
        for (let repeat = 0; repeat < 2; repeat += 1) {
          events.push({ type: 'tool/result', data: { turn: 1, step: step - 1,
            error: { code: `DIFFERENT_BLOCKER_${index}` },
            message: { content: [{ type: 'text', text: `Distinct blocker ${index}` }] },
          } })
        }
        expect(await modelAt(step)).toBe('gpt-6.2-sol')
        expect(await modelAt(step + 1)).toBe('gpt-6-luna')
      }
      events.push({ type: 'tool/result', data: { turn: 1, step: 11,
        error: { code: 'DIFFERENT_BLOCKER_3' },
        message: { content: [{ type: 'text', text: 'Distinct blocker 3' }] } } })
      expect(await modelAt(12)).toBe('gpt-6-luna')
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('lets Luna Max consult Sol when stuck, then automatically resumes Luna Max', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'read', description: 'inspect error', parameters: { type: 'object' } },
    ] }))
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Repara la integración del proyecto y comprueba el error' }] } },
      { type: 'assistant/message', data: { turn: 1, step: 2,
        message: { source: { model: 'gpt-6-luna' },
          content: [{ type: 'text', text: 'No encuentro cómo resolver este bloqueo; necesito consultar a Sol.' }] } } },
    ]
    const steered: unknown[] = []
    const agent = { session: {
      events, append: (type: string, data: unknown) => { events.push({ type, data }) },
    }, options: {},
    steer: (value: unknown) => { steered.push(value) } } as unknown as Agent
    ctx.agent = agent
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      expect(steered).toHaveLength(1)
      expect(JSON.stringify(steered[0])).toContain('Review ONE focused strategy')
      events.push({ type: 'step/start', data: { turn: 1, step: 1 } },
        { type: 'step/start', data: { turn: 1, step: 2 } })
      const strategyAssembly = await ctx.systemPrompt.assemble()
      const strategyIdentity = strategyAssembly.sections.find(item => item.name === 'phoenix:auto-visible-handoff')?.text
      expect(strategyIdentity).toContain('You are Kira herself using the selected strategy/planner model')
      expect(strategyIdentity).toContain('Speak directly to the user in your own first-person voice')
      expect(strategyIdentity).toContain('Never address yourself as "Kira, ..."')
      expect(strategyIdentity).not.toContain('You are Sol 6.1 consulted by Kira')
      expect(strategyAssembly.tools).toHaveLength(0)
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 3, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({ model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('low') })
      events.push({ type: 'assistant/message', data: { turn: 1, step: 3,
        message: { source: { model: 'gpt-6.2-sol' },
          content: [{ type: 'text', text: 'Estrategia: aislar el error y corregir su origen.' }] } } })
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      expect(steered).toHaveLength(2)
      expect(JSON.stringify(steered[1])).toContain('Resume the SAME unfinished mission')
      expect(JSON.stringify(steered[1])).toContain('You are Kira: you just completed a focused review on the planning model')
      events.push({ type: 'step/start', data: { turn: 1, step: 3 } })
      const resumedAssembly = await ctx.systemPrompt.assemble()
      expect(resumedAssembly.sections.find(item => item.name === 'phoenix:auto-visible-handoff')?.text)
        .toContain('still Kira, coordinating through Eclipse')
      expect(resumedAssembly.tools.map(tool => tool.name)).toContain('read')
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 4, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('captures the selected default on first dispatch while blank sessions observe changes', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const session = Session.create(SessionId('default-preference'))
    const agent = { session, options: {} } as unknown as Agent
    ctx.agent = agent
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-6-sol' }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    try {
      await ctx.systemPrompt.assemble()
      expect(session.events).toHaveLength(0)
      selection.current = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Fix router.ts.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      await ctx.systemPrompt.assemble()
      const signal = new AbortController().signal
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' }))).resolves.toMatchObject({ model: 'gpt-6.2-sol' })
      expect(session.events.filter(event => event.type === 'agent/model-selection').map(event => event.data)).toEqual([
        { selection: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, source: 'default' },
      ])
      await agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' }))
      expect(session.events.filter(event => event.type === 'agent/model-selection')).toHaveLength(1)
      expect(session.events.find(event => event.type === 'agent/model-selection')).not.toHaveProperty('surfaceOp')
      expect(session.events.find(event => event.type === 'agent/model-selection')).not.toHaveProperty('ignorable')
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('runs a real Sol plan then Luna Max lead when Kira Max preset starts on the Luna seat', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'spawn_teammate', description: 'real specialist', parameters: { type: 'object' } },
    ] }))
    const id = SessionId('kira-max-sol-to-luna')
    const empty = Session.create(id)
    const session = Session.create(id, undefined, { ...empty.header, agentPreset: 'kira-max' })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Crea UME-PRUEBA.txt con un especialista y verifica su contenido' }],
    }), { surfaceOp: 'append' })
    const agent = { id, session, options: { provider: 'openai-codex', model: 'gpt-6-luna' },
      steer: () => undefined } as unknown as Agent
    ctx.agent = agent
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-6-luna' }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const signal = new AbortController().signal
    try {
      const first = await ctx.systemPrompt.assemble()
      const planIdentity = first.sections.find(item => item.name === 'phoenix:auto-visible-handoff')?.text
      expect(planIdentity).toContain('you are Kira herself, preparing the execution brief')
      expect(planIdentity).toContain('Speak as Kira to the user in first person')
      expect(first.tools).toHaveLength(0)
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 1, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({
        provider: 'openai-codex', model: 'gpt-6.2-sol',
        reasoningEffort: ReasoningEffortId('low'),
      })
      session.append('step/start', { turn: 1, step: 1 })
      const operational = await ctx.systemPrompt.assemble()
      expect(operational.tools.map(tool => tool.name)).toContain('spawn_teammate')
      const operationalIdentity = operational.sections.find(item => item.name === 'phoenix:auto-visible-handoff')?.text
      expect(operationalIdentity).toContain('coordinating through Eclipse')
      expect(operationalIdentity).toContain('still Kira')
      await expect(agentEvents(ctx, agent).waterfall(
        'agent/request', { turn: 1, step: 2, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }),
      )).resolves.toMatchObject({
        provider: 'openai-codex', model: 'gpt-6-luna',
        reasoningEffort: ReasoningEffortId('max'),
      })
      expect(selection.current?.model).toBe('gpt-6-luna')
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('keeps an explicitly selected Codex model in charge of every Lead step, even with legacy handoff', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const session = Session.create(SessionId('selected-kira-orchestrator'))
    const selected = { provider: 'openai-codex', model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('xhigh') }
    persistModelSelectionPreference(session, selected, 'explicit')
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Arregla el proyecto y comprueba los resultados.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const agent = { session, options: { ...selected } } as unknown as Agent
    ctx.agent = agent
    const ref: ModelSelectionRef = { current: selected, assembled: undefined }
    const dispose = installModelSelection(ctx, ref, defaultExecutionHandoff)
    try {
      await ctx.systemPrompt.assemble()
      for (const step of [1, 2, 3]) {
        await expect(agentEvents(ctx, agent).waterfall(
          'agent/request', { turn: 1, step, signal: new AbortController().signal },
          () => Promise.resolve({ provider: 'seed', model: 'seed' }),
        )).resolves.toEqual(selected)
      }
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('restores explicit planner preference independently of the serving Luna request header', () => {
    const session = Session.create(SessionId('explicit-preference'))
    const selected = { provider: 'openai-codex', model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('xhigh') }
    expect(latestModelSelectionPreference(session)).toBeUndefined()
    expect(persistModelSelectionPreference(session, selected, 'explicit')).toBe(true)
    expect(persistModelSelectionPreference(session, { ...selected }, 'explicit')).toBe(false)
    session.append('request/header', { header: { config: { provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') } }, reason: 'initial' })
    const restored = Session.fromRestore(session.id, structuredClone(session.events), structuredClone(session.header))
    expect(restored.requestHeader()?.config.model).toBe('gpt-6-luna')
    expect(latestModelSelectionPreference(restored)).toEqual({ selection: selected, source: 'explicit' })
    expect(persistModelSelectionPreference(restored, { provider: 'deepseek', model: 'deepseek-v4-pro' }, 'explicit')).toBe(true)
    expect(latestModelSelectionPreference(restored)).toEqual({ selection: { provider: 'deepseek', model: 'deepseek-v4-pro' }, source: 'explicit' })
  })

  it('does not replace a newer explicit preference with an older assembled default', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const session = Session.create(SessionId('selection-race'))
    const agent = { session, options: {} } as unknown as Agent
    ctx.agent = agent
    const older = { provider: 'openai-codex', model: 'gpt-6-sol' }
    const newer = { provider: 'openai-codex', model: 'gpt-6-astra' }
    const selection: ModelSelectionRef = { current: older, assembled: undefined }
    const dispose = installModelSelection(ctx, selection)
    try {
      await ctx.systemPrompt.assemble()
      persistModelSelectionPreference(session, newer, 'explicit')
      selection.current = newer
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 1, signal: new AbortController().signal }, () => Promise.resolve(older))).resolves.toEqual(older)
      expect(latestModelSelectionPreference(session)).toEqual({ selection: newer, source: 'explicit' })
      expect(session.events).toHaveLength(1)
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('accepts only an explicit Jev choice from the supplied same-family candidates', () => {
    const candidates = ['gpt-5.6-sol', 'gpt-5.6-luna']
    expect(jevSelectedModelId({
      structuredContent: {
        data: {
          result: { selected_model: 'gpt-5.6-luna' },
        },
      },
    }, candidates)).toBe('gpt-5.6-luna')
    expect(jevSelectedModelId({
      structuredContent: {
        data: {
          result: { selected_model: 'claude-sonnet' },
        },
      },
    }, candidates)).toBeUndefined()
    expect(jevSelectedModelId({
      probabilities: {
        'gpt-5.6-sol': 0.1,
        'gpt-5.6-luna': 0.9,
      },
    }, candidates)).toBeUndefined()
  })

  it('classifies narrow social, runtime-meta, and casual-reaction turns for the low-latency path', () => {
    expect(isConversationalFastPathText('hola')).toBe(true)
    for (const greeting of [
      'como va tu dia', '¿Cómo va tu día?', 'Hola, ¿cómo va tu día?',
      'Kira, ¿qué tal tu día?', 'cómo te ha ido hoy', 'cómo ha ido tu día',
      "How's your day going?", 'How is your day?',
    ]) expect(isConversationalFastPathText(greeting), greeting).toBe(true)
    for (const task of [
      'cómo va tu día y revisa el repositorio',
      'cómo va tu día de trabajo en el PR',
      'cómo va la calibración hoy',
      'cómo va tu día y busca las noticias',
    ]) expect(isConversationalFastPathText(task), task).toBe(false)
    expect(isConversationalFastPathText('hola kira')).toBe(true)
    expect(isConversationalFastPathText('¡Hola, Kira!')).toBe(true)
    expect(isConversationalFastPathText('Kira, hola')).toBe(true)
    expect(isConversationalFastPathText('buenas tardes Fénix')).toBe(true)
    expect(isConversationalFastPathText('hola Kira, revisa el repo')).toBe(false)
    for (const question of ['que es la tiroides', 'que es la tiroides y sus funciones', 'Hola, ¿qué es la tiroides?', 'what is the thyroid', 'cómo funciona la memoria']) {
      expect(isConversationalFastPathText(question), question).toBe(false)
      expect(isContextualConversationFastPathText(question), question).toBe(false)
    }
    expect(isConversationalFastPathText('hola Kira, ¿qué tiempo hace hoy?')).toBe(false)
    expect(isConversationalFastPathText('como te va que se cuenta')).toBe(true)
    expect(isConversationalFastPathText('¿cómo te va, qué se cuenta?')).toBe(true)
    expect(isConversationalFastPathText('hola, cómo te va, qué se cuenta')).toBe(true)
    expect(isConversationalFastPathText('que quieres que hagamos')).toBe(false)
    expect(isContextualConversationFastPathText('que quieres que hagamos')).toBe(true)
    expect(isContextualConversationFastPathText('¿qué te gustaría que hagamos?')).toBe(true)
    expect(isContextualConversationFastPathText('de qué hablamos')).toBe(true)
    expect(isConversationalFastPathText('cuéntame algo bueno')).toBe(true)
    expect(isConversationalFastPathText('¿estás usando Jev?')).toBe(true)
    expect(isConversationalFastPathText('gracias')).toBe(true)
    expect(isConversationalFastPathText('eso parece un pollo pavo bien feo jajja')).toBe(true)
    expect(isConversationalFastPathText('a mi super')).toBe(true)
    expect(isConversationalFastPathText('yo estoy súper')).toBe(true)
    expect(isConversationalFastPathText('me siento genial')).toBe(true)
    for (const continuation of [
      'dale',
      'sí',
      'ok',
      'perfecto',
      'listo',
      'bien',
      'no',
      'claro',
      'adelante',
      'continúa',
      'hazlo',
      'go ahead',
    ]) {
      expect(isConversationalFastPathText(continuation)).toBe(false)
    }
    expect(isConversationalFastPathText('revisa el repo y arregla el error')).toBe(false)
    expect(isConversationalFastPathText('qué se cuenta de OpenAI hoy')).toBe(false)
    expect(isConversationalFastPathText('qué quieres que hagamos con Phoenix')).toBe(false)
    expect(isContextualConversationFastPathText('qué quieres que hagamos con Phoenix')).toBe(false)
    expect(isConversationalFastPathText('cómo te va el build de Phoenix')).toBe(false)
    expect(isConversationalFastPathText('¿esto parece un error de memoria?')).toBe(false)
    expect(isConversationalFastPathText('qué tiempo hace hoy')).toBe(false)
    expect(isConversationalFastPathText('https://example.com')).toBe(false)
  })

  it('classifies ordinary conversation and bounded one-step tool requests for Luna Max', () => {
    for (const quick of [
      'hola kira',
      '¿cómo estás?',
      '¿qué es un algoritmo?',
      '¿qué es arquitectura de software?',
      '¿qué significa un sistema complejo?',
      'explícame qué significa caché',
      'abre YouTube',
      'Kira, busca el enlace oficial',
      'corrige una palabra de este texto',
      'cambia el color del botón',
      'actualiza el archivo README.md',
      'crea una carpeta temporal',
    ]) expect(isPhoenixAutoQuickTurn(quick), quick).toBe(true)

    for (const planned of [
      'dale',
      'revisa main y stable',
      'revisa el repositorio y arregla todos los errores',
      'crea un videojuego completo con tres niveles',
      'explica en detalle cómo diseñar una arquitectura hospitalaria',
      'haz un sistema hospitalario con varios módulos',
      'crea una app de facturación',
      'quiero que me crees una aplicación para una clínica',
      '¿puedes diseñar una plataforma hospitalaria?',
      'corrige el problema de seguridad en producción',
      'despliega el proyecto a producción',
      'actualiza la base de datos y después reinicia el servidor',
      'consulta el historial de un paciente',
    ]) expect(isPhoenixAutoQuickTurn(planned), planned).toBe(false)
  })

  it('executes simple actions on Luna Max with tools available and plans complex actions with Sol', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'revisa el archivo README.md' }] } },
    ]
    const agent = {
      session: { events, append: (type: string, data: unknown) => { events.push({ type, data }) } },
      options: {},
    } as unknown as Agent
    ctx.agent = agent
    const signal = new AbortController().signal
    try {
      const simple = await ctx.systemPrompt.assemble()
      expect(simple.tools.some(tool => tool.name === 'read')).toBe(true)
      expect(simple.sections.some(section => section.name === 'phoenix:auto-visible-handoff')).toBe(false)
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 1, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }))).resolves.toMatchObject({
        provider: 'openai-codex', model: 'gpt-6-luna',
        reasoningEffort: ReasoningEffortId('max'),
      })

      events.push({ type: 'turn/start', data: { turn: 2 } },
        { type: 'user/message', data: { source: { kind: 'user' },
          content: [{ type: 'text', text: 'crea un sistema hospitalario con varios módulos' }] } })
      const complex = await ctx.systemPrompt.assemble()
      expect(complex.sections.some(section => section.name === 'phoenix:auto-visible-handoff')).toBe(true)
      expect(complex.tools).toEqual([])
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 2, step: 1, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }))).resolves.toMatchObject({
        provider: 'openai-codex', model: 'gpt-6.2-sol',
      })

      const boundedTask = [
        'Construye un módulo Python 3.11 llamado ratelimiter sin dependencias externas.',
        'Dos algoritmos Token Bucket y Sliding Window Log con interfaz allow y retry_after.',
        'Debe ser thread-safe, con reloj inyectable y expiración de claves inactivas.',
        'Entrega pruebas pytest de concurrencia y README.md con ejemplos y requisitos verificables.',
      ].join(' ')
      events.push({ type: 'turn/start', data: { turn: 3 } },
        { type: 'user/message', data: { source: { kind: 'user' },
          content: [{ type: 'text', text: boundedTask }] } })
      const bounded = await ctx.systemPrompt.assemble()
      expect(bounded.tools.some(tool => tool.name === 'read')).toBe(true)
      expect(bounded.sections.some(section => section.name === 'phoenix:auto-visible-handoff')).toBe(false)
      await expect(agentEvents(ctx, agent).waterfall('agent/request', { turn: 3, step: 1, signal },
        () => Promise.resolve({ provider: 'seed', model: 'seed' }))).resolves.toMatchObject({
        provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max'),
      })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('keeps every provider specialist delegation inside the real Kira Team path', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [
        { name: 'read', description: 'read a file', parameters: { type: 'object' } },
        { name: 'spawn_teammate', description: 'create a Kira teammate', parameters: { type: 'object' } },
        { name: 'subagent', description: 'legacy subagent', parameters: { type: 'object' } },
        { name: 'subagent_fork', description: 'legacy fork', parameters: { type: 'object' } },
        { name: 'codex_auto_review', description: 'Codex native auto-review worker', parameters: { type: 'object' } },
      ],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)

    const autoAssembly = await ctx.systemPrompt.assemble()
    expect(autoAssembly.tools.map(tool => tool.name).sort()).toEqual(['codex_auto_review', 'read', 'spawn_teammate'])
    expect(selection.assembledToolCount).toBe(3)

    selection.current = { provider: 'openai-codex', model: 'gpt-6-luna' }
    const explicitAssembly = await ctx.systemPrompt.assemble()
    expect(explicitAssembly.tools.map(tool => tool.name).sort()).toEqual(['codex_auto_review', 'read', 'spawn_teammate'])

    selection.current = { provider: 'deepseek', model: 'deepseek-v4-pro' }
    const nonCodexAssembly = await ctx.systemPrompt.assemble()
    expect(nonCodexAssembly.tools.map(tool => tool.name).sort()).toEqual(['read', 'spawn_teammate'])

    dispose()
    await ctx.fiber.dispose()
  })

  it('keeps Luna Max for small Team demonstrations in automatic mode', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const userMessage = (value: string) => ({
      type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: value }] },
    })
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      userMessage('quiero verte en acción con tu equipo vamos has una pequeña prueba'),
    ]
    const agent = { session: { events }, options: {} } as unknown as Agent
    const signal = new AbortController().signal
    try {
      expect(isBriefTeamDemonstration('quiero verte en accion con tu equipo vamos has una pequena prueba')).toBe(true)
      expect(isBriefTeamDemonstration('haz una prueba con tu equipo en github repo')).toBe(false)
      expect(isBriefTeamDemonstration('Hola, ¿cómo estás?')).toBe(false)
      await ctx.systemPrompt.assemble()
      const quickPolicy = await ctx.systemPrompt.assemble()
      expect(quickPolicy.sections.some(item => item.name === 'phoenix:auto-visible-handoff'
        && item.text.includes('Kira planning with Sol'))).toBe(false)
      await expect(agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 1, step: 1, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' })))
        .resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
      await expect(agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 1, step: 2, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' })))
        .resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('exposes the first-step Sol plan policy, then provides a Luna Max execution brief', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Comprueba Phoenix Game Studio y verifica su disponibilidad' }] } },
    ]
    const agent = { options: {}, session: { events } } as unknown as Agent
    ctx.agent = agent
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection)
    try {
      const first = await ctx.systemPrompt.assemble()
      const firstPolicy = first.sections.find(item => item.name === 'phoenix:auto-visible-handoff')?.text
      expect(firstPolicy).toContain('**Plan:**')
      expect(firstPolicy).toContain('user-visible')
      events.push({ type: 'step/start', data: { turn: 1, step: 1 } })
      const second = await ctx.systemPrompt.assemble()
      const secondPolicy = second.sections.find(item => item.name === 'phoenix:auto-visible-handoff')?.text
      expect(secondPolicy).toContain('already-approved execution brief')
      expect(secondPolicy).not.toContain('FIRST step')
      events.push(
        { type: 'turn/start', data: { turn: 2 } },
        { type: 'user/message', data: { source: { kind: 'user' },
          content: [{ type: 'text', text: 'Hola, ¿qué tal?' }] } },
      )
      const social = await ctx.systemPrompt.assemble()
      expect(social.sections.some(item => item.name === 'phoenix:auto-visible-handoff')).toBe(false)
      events.push(
        { type: 'turn/start', data: { turn: 3 } },
        { type: 'user/message', data: { source: { kind: 'user' },
          content: [{ type: 'text', text: 'Crea una gráfica de línea ficticia de ejemplo' }] } },
      )
      const preview = await ctx.systemPrompt.assemble()
      expect(preview.sections.some(item => item.name === 'phoenix:auto-visible-handoff')).toBe(false)
      selection.current = { provider: 'deepseek', model: 'deepseek-v4-pro' }
      const external = await ctx.systemPrompt.assemble()
      expect(external.sections.some(item => item.name === 'phoenix:auto-visible-handoff')).toBe(false)
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('hands off Sol\'s actual visible plan to Kira on Luna Max exactly once before requiring real Team work', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'spawn_teammate', description: 'assign real work', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'quiero verte en accion con tu equipo haz una pequeña prueba' }] } },
      { type: 'assistant/message', data: { turn: 1, step: 1, message: {
        source: { provider: 'openai-codex', model: 'gpt-6.2-sol' },
        content: [{ type: 'text', text: '**Plan:** Haré una pequeña prueba; asignaré una verificación y compartiré evidencia.' }],
      } } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, options: {}, steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      expect(steered).toHaveLength(1)
      expect(JSON.stringify(steered[0])).toContain('visible **Plan:**')
      expect(JSON.stringify(steered[0])).toContain('spawn_teammate')
      expect(JSON.stringify(steered[0])).not.toContain('Phoenix Auto team admission')
      await expect(agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 1, step: 2, signal }, () => Promise.resolve({ provider: 'seed', model: 'seed' })))
        .resolves.toMatchObject({ model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') })
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('routes Phoenix Auto from a real Sol planning request to Luna Max orchestration', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
        },
      },
    ]
    const agent = { session: { events } } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: ReasoningEffortId('low'),
    })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('uses Sol low for initial planning even on difficult Phoenix Auto work', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{
                type: 'text',
                text: 'Refactoriza la arquitectura completa, migra varios paquetes y deja todo el CI verde.',
              }],
            },
          },
        ],
      },
    } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: ReasoningEffortId('medium'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('routes real Team handoffs to Luna Max and one low-effort Sol consultation', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: {
            kind: 'team-message',
            messageId: 'team-result-1',
            purpose: 'result',
          },
          content: [{ type: 'text', text: 'La Forja terminó el cambio y las pruebas focales pasan.' }],
        },
      },
    ]
    const agent = { session: { events } } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    events.push(
      { type: 'turn/start', data: { turn: 2 } },
      {
        type: 'user/message',
        data: {
          source: {
            kind: 'team-message',
            messageId: 'team-blocker-1',
            purpose: 'blocker',
          },
          content: [{ type: 'text', text: 'La Forja encontró dos estrategias incompatibles y necesita dirección.' }],
        },
      },
    )

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 2, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: ReasoningEffortId('low'),
    })
    // One blocker briefly consults Sol at low effort; Kira then returns to Luna Max.
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 2, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('continues a Phoenix Auto task when the Sol planning step stops before executing tools', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
        },
      },
    ]
    const steered: unknown[] = []
    const agent = {
      session: { events },
      steer: (message: unknown) => { steered.push(message) },
    } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }

    await ctx.systemPrompt.assemble()
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: ReasoningEffortId('low'),
    })
    events.push({
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: {
          source: { provider: 'openai-codex', model: 'gpt-6.2-sol' },
          content: [{ type: 'text', text: 'Primero revisaré el router y después ejecutaré las pruebas.' }],
        },
      },
    })

    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
    expect(steered).toHaveLength(1)
    expect(JSON.stringify(steered[0])).toMatch(/execute the next concrete action/i)

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('recovers when Sol later announces another action and stops instead of doing it', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Revisa Phoenix y arregla el problema.' }],
        },
      },
    ]
    const steered: unknown[] = []
    const agent = {
      session: { events },
      steer: (message: unknown) => { steered.push(message) },
    } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }

    await ctx.systemPrompt.assemble()
    await agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )
    events.push({
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: {
          source: { provider: 'openai-codex', model: 'gpt-6.2-sol' },
          content: [{ type: 'text', text: 'Voy a revisar primero los archivos relevantes.' }],
        },
      },
    })
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })

    await agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )
    events.push(
      {
        type: 'tool/call',
        data: { turn: 1, step: 2, name: 'read', arguments: '{"path":"router.ts"}' },
      },
      {
        type: 'tool/result',
        data: {
          turn: 1,
          step: 2,
          message: { role: 'tool', content: [{ type: 'text', text: 'router contents' }] },
        },
      },
      {
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 3,
          message: {
            source: { provider: 'openai-codex', model: 'gpt-6.2-sol' },
            content: [{
              type: 'text',
              text: 'Para ir más rápido, usaré la vía directa para cada tarea y haré pruebas focalizadas.',
            }],
          },
        },
      },
    )

    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
    expect(steered).toHaveLength(2)
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 4, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: ReasoningEffortId('low'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('does not override a same-step tool action that intentionally concludes the turn', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'browser_open', description: 'open a page', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Abre la interfaz y comprueba que cargue.' }],
        },
      },
      {
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 1,
          message: {
            source: { provider: 'openai-codex', model: 'gpt-6.2-sol' },
            content: [
              { type: 'text', text: 'Ahora comprobaré la interfaz.' },
              { type: 'tool-call', id: 'call-1', name: 'browser_open', arguments: '{"url":"http://127.0.0.1:3080"}' },
            ],
          },
        },
      },
      {
        type: 'tool/call',
        data: { turn: 1, step: 1, name: 'browser_open', arguments: '{"url":"http://127.0.0.1:3080"}' },
      },
      {
        type: 'tool/result',
        data: {
          turn: 1,
          step: 1,
          message: { role: 'tool', content: [{ type: 'text', text: 'opened' }] },
        },
      },
    ]
    const steered: unknown[] = []
    const agent = {
      session: { events },
      steer: (message: unknown) => { steered.push(message) },
    } as unknown as Agent
    const signal = new AbortController().signal

    await ctx.systemPrompt.assemble()
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
    expect(steered).toEqual([])

    dispose()
    await ctx.fiber.dispose()
  })

  it('does not extend a Phoenix Auto turn that reports concrete completion', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
        },
      },
      {
        type: 'tool/call',
        data: { turn: 1, step: 2, name: 'read', arguments: '{"path":"router.ts"}' },
      },
      {
        type: 'tool/result',
        data: {
          turn: 1,
          step: 2,
          message: { role: 'tool', content: [{ type: 'text', text: 'done' }] },
        },
      },
      {
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 3,
          message: {
            source: { provider: 'openai-codex', model: 'gpt-6-luna' },
            content: [{ type: 'text', text: 'Corregido. Los tests pasan y el cambio quedó verificado.' }],
          },
        },
      },
    ]
    const steered: unknown[] = []
    const agent = {
      session: { events },
      steer: (message: unknown) => { steered.push(message) },
    } as unknown as Agent
    const signal = new AbortController().signal

    await ctx.systemPrompt.assemble()
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
    expect(steered).toEqual([])

    dispose()
    await ctx.fiber.dispose()
  })

  it('routes simple fictional visual requests directly to Luna Max, retaining Sol for actual multi-step work', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'phoenix_visualize', description: 'inline chart', parameters: { type: 'object' } },
      { name: 'spawn_teammate', description: 'create Kira teammate', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [{ type: 'turn/start', data: { turn: 1 } }]
    const agent = { session: { events }, options: {} } as unknown as Agent
    const signal = new AbortController().signal
    const seed = { provider: 'seed', model: 'seed' }
    await ctx.systemPrompt.assemble()
    for (const text of ['crea un grafico ficticio', 'genera una tabla de ejemplo', 'create a sample chart']) {
      events.push({ type: 'user/message', data: {
        source: { kind: 'user' }, content: [{ type: 'text', text }],
      } })
      await expect(agentEvents(ctx, agent).waterfall('agent/request',
        { turn: 1, step: 1, signal }, () => Promise.resolve(seed))).resolves.toMatchObject({
        model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max'),
      })
      events.pop()
    }
    events.push({ type: 'user/message', data: {
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Crea un gráfico ficticio y después intégralo en un reporte de producción.' }],
    } })
    await expect(agentEvents(ctx, agent).waterfall('agent/request',
      { turn: 1, step: 1, signal }, () => Promise.resolve(seed))).resolves.toMatchObject({
      model: 'gpt-6.2-sol', reasoningEffort: ReasoningEffortId('low'),
    })
    dispose()
    await ctx.fiber.dispose()
  })

  it('closes a verified fictitious graphic without the Phoenix Auto team admission loop', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'phoenix_visualize', description: 'inline chart', parameters: { type: 'object' } },
      { name: 'spawn_teammate', description: 'create Kira teammate', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: {
        source: { kind: 'user' }, content: [{ type: 'text', text: 'crea un grafico ficticio' }],
      } },
      { type: 'tool/call', data: {
        turn: 1, step: 1, callId: 'visual-1', name: 'phoenix_visualize',
        arguments: '{"title":"Tendencia de ejemplo","visual":{"visualType":"chart","chartType":"line","demo":true}}',
      } },
      { type: 'tool/result', data: {
        turn: 1, step: 1, message: {
          source: { kind: 'tool', callId: 'visual-1' },
          content: [{ type: 'tool-result', toolCallId: 'visual-1', isError: false,
            content: [{ type: 'text', text: 'Rich visual ready: Tendencia de ejemplo' }] }],
        },
      } },
      { type: 'assistant/message', data: {
        turn: 1, step: 1, message: {
          source: { provider: 'openai-codex', model: 'gpt-6-luna' },
          content: [{ type: 'text', text: 'Gráfico de ejemplo generado y mostrado.' }],
        },
      } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
    expect(steered).toEqual([])

    // An invalid/failed visual receipt must not spawn a teammate as a fake
    // repair when the agent has already chosen to finish this turn.
    const result = events.find(event => event.type === 'tool/result')
    if (result === undefined) throw new Error('expected visual result fixture')
    const success = result.data
    result.data = { turn: 1, step: 1, error: { code: 'INVALID_VISUAL' }, message: success }
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
    expect(steered).toEqual([])
    result.data = success

    // Previous-turn evidence cannot count for another user's request.
    events.push({ type: 'turn/start', data: { turn: 2 } })
    events.push({ type: 'user/message', data: {
      source: { kind: 'user' }, content: [{ type: 'text', text: 'crea un grafico ficticio' }],
    } })
    events.push({ type: 'assistant/message', data: {
      turn: 2, step: 1, message: {
        source: { provider: 'openai-codex', model: 'gpt-6-luna' },
        content: [{ type: 'text', text: 'Lo haré ahora.' }],
      },
    } })
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 2, signal })
    expect(steered).toHaveLength(1)
    expect(JSON.stringify(steered[0])).toContain('Execute the next concrete action')

    dispose()
    await ctx.fiber.dispose()
  })

  it('lets Kira finish an actionable task without mandatory Team delegation', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [
        { name: 'read', description: 'read a file', parameters: { type: 'object' } },
        { name: 'spawn_teammate', description: 'create a Kira teammate', parameters: { type: 'object' } },
      ],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
        },
      },
      {
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 3,
          message: {
            source: { provider: 'openai-codex', model: 'gpt-6-luna' },
            content: [{ type: 'text', text: 'Corregido y verificado.' }],
          },
        },
      },
    ]
    const steered: unknown[] = []
    const agent = {
      session: { events },
      steer: (message: unknown) => { steered.push(message) },
    } as unknown as Agent
    const signal = new AbortController().signal

    await ctx.systemPrompt.assemble()
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })

    expect(steered).toEqual([])

    dispose()
    await ctx.fiber.dispose()
  })

  it('does not resume completed operations regardless of tool/provider when Kira ends the turn', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'read', description: 'inspect a file', parameters: { type: 'object' } },
      { name: 'spawn_teammate', description: 'optional Team delegation', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Revisa la configuración del navegador de Phoenix.' }] } },
      { type: 'tool/call', data: { turn: 1, step: 2, callId: 'read-1', name: 'read', arguments: '{}' } },
      { type: 'tool/result', data: { turn: 1, step: 2, message: {
        source: { kind: 'tool', callId: 'read-1' }, content: [
          { type: 'tool-result', toolCallId: 'read-1', isError: false,
            content: [{ type: 'text', text: 'viewport=1280' }] },
        ],
      } } },
      { type: 'assistant/message', data: { turn: 1, step: 3,
        message: { source: { model: 'gpt-6-luna' },
          content: [{ type: 'text', text: 'La revisión está completa. Configuración: 1280 px. No queda trabajo pendiente.' }] } } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      for (const step of [3, 4, 5, 6, 7, 8]) {
        if (step > 3) {
          events.push({ type: 'assistant/message', data: { turn: 1, step,
            message: { source: { model: 'gpt-6-luna' },
              content: [{ type: 'text', text: 'La revisión ya terminó; configuración comprobada.' }] } } })
        }
        await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      }
      expect(steered).toHaveLength(0)
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('never injects Team admission after a final Kira answer across repeated stopping callbacks', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'read', description: 'read source', parameters: { type: 'object' } },
      { name: 'spawn_teammate', description: 'delegate work', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Arregla el router.ts y ejecuta los tests' }] } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      for (let step = 2; step <= 12; step += 1) {
        events.push({ type: 'assistant/message', data: { turn: 1, step,
          message: { source: { model: 'gpt-6-luna' },
            content: [{ type: 'text', text: 'Corregido y verificado, sin trabajo adicional.' }] } } })
        await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      }
      expect(steered).toEqual([])
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('never resurrects a user-stopped turn with Team admission or execution continuation', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'spawn_teammate', description: 'delegate work', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Prueba GitHub MCP' }] } },
      { type: 'assistant/message', data: { turn: 1, step: 2, message: {
        source: { model: 'gpt-6-luna' }, content: [{ type: 'text', text: 'Voy a probarlo ahora.' }],
      } } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
      expect(steered).toHaveLength(0)
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('treats first-step terminal replies as final but preserves unfinished Sol execution handoff', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({ schemas: [
      { name: 'spawn_teammate', description: 'optional peer', parameters: { type: 'object' } },
    ] }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }, assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'text', text: 'Prueba la interfaz de Phoenix.' }] } },
      { type: 'assistant/message', data: { turn: 1, step: 1,
        message: { source: { model: 'gpt-6.2-sol' },
          content: [{ type: 'text', text: 'Tarea completada. No hay nada pendiente.' }] } } },
    ]
    const steered: unknown[] = []
    const agent = { session: { events }, steer: (message: unknown) => { steered.push(message) } } as unknown as Agent
    const signal = new AbortController().signal
    try {
      await ctx.systemPrompt.assemble()
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
      expect(steered).toEqual([])
      events.push({ type: 'turn/start', data: { turn: 2 } }, { type: 'user/message', data: {
        source: { kind: 'user' }, content: [{ type: 'text', text: 'Prueba la interfaz de Phoenix otra vez.' }],
      } }, { type: 'assistant/message', data: { turn: 2, step: 1, message: {
        source: { model: 'gpt-6.2-sol' }, content: [{ type: 'text', text: '**Plan:** comprobar interfaz y verificar.' }],
      } } })
      await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 2, signal })
      expect(steered).toHaveLength(1)
      expect(JSON.stringify(steered[0])).toContain('visible **Plan:**')
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it('allows Phoenix Auto to close after a real teammate result reaches Kira', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [
        { name: 'read', description: 'read a file', parameters: { type: 'object' } },
        { name: 'spawn_teammate', description: 'create a Kira teammate', parameters: { type: 'object' } },
      ],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
        },
      },
      {
        type: 'user/message',
        data: {
          source: { kind: 'team-message', messageId: 'team-result-1', purpose: 'result' },
          content: [{ type: 'text', text: 'Orión verificó el cambio y las pruebas pasan.' }],
        },
      },
      {
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 4,
          message: {
            source: { provider: 'openai-codex', model: 'gpt-6-luna' },
            content: [{ type: 'text', text: 'Resultado integrado y verificado.' }],
          },
        },
      },
    ]
    const steered: unknown[] = []
    const agent = {
      session: { events },
      steer: (message: unknown) => { steered.push(message) },
    } as unknown as Agent
    const signal = new AbortController().signal

    await ctx.systemPrompt.assemble()
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })

    expect(steered).toEqual([])

    dispose()
    await ctx.fiber.dispose()
  })

  it('routes a named Kira greeting directly to Luna Max without planning', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'hola kira' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve({
        provider: 'openai-codex',
        model: PHOENIX_CODEX_AUTO_MODEL,
      }),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('rescues repeated Phoenix Auto failures with Sol, then resumes Luna Max coordination', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
        },
      },
      {
        type: 'tool/result',
        data: {
          turn: 1,
          step: 2,
          error: { name: 'ToolError', code: 'TS2345' },
          message: { role: 'tool', content: [{ type: 'text', text: 'TS2345 at router.ts:42' }] },
        },
      },
      {
        type: 'tool/result',
        data: {
          turn: 1,
          step: 3,
          error: { name: 'ToolError', code: 'TS2345' },
          message: { role: 'tool', content: [{ type: 'text', text: 'TS2345 at router.ts:84' }] },
        },
      },
    ]
    const agent = { session: { events } } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL }
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 4, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: ReasoningEffortId('low'),
    })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 5, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('synchronizes Phoenix Auto provider identity without persisting the synthetic model id', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: PHOENIX_CODEX_AUTO_MODEL },
      assembled: undefined,
    }
    const agent = {
      options: { provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: ReasoningEffortId('high') },
      session: { events: [] },
    } as unknown as Agent
    ctx.agent = agent
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)

    await ctx.systemPrompt.assemble()

    expect(agent.options.provider).toBe('openai-codex')
    expect(agent.options.model).toBe('deepseek-v4-pro')
    expect(agent.options.reasoningEffort).toBe(ReasoningEffortId('high'))

    dispose()
    await ctx.fiber.dispose()
  })

  it('synchronizes live AgentOptions to a concrete non-Codex selection before delegation tools run', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'deepseek', model: 'deepseek-v4-pro' },
      assembled: undefined,
    }
    const agent = {
      options: { provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') },
      session: { events: [] },
    } as unknown as Agent
    ctx.agent = agent
    const dispose = installModelSelection(ctx, selection)

    await ctx.systemPrompt.assemble()

    expect(agent.options.provider).toBe('deepseek')
    expect(agent.options.model).toBe('deepseek-v4-pro')
    expect(agent.options.reasoningEffort).toBeUndefined()

    dispose()
    await ctx.fiber.dispose()
  })

  it('keeps an explicit selection exact when adaptive handoff is not installed', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selected = {
      provider: 'openai-codex',
      model: 'gpt-6.2-sol',
      reasoningEffort: ReasoningEffortId('xhigh'),
    } as const
    const selection: ModelSelectionRef = { current: selected, assembled: undefined }
    const dispose = installModelSelection(ctx, selection)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'hola' }],
        },
      },
    ]
    const agent = { session: { events } } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { provider: 'seed', model: 'seed', reasoningEffort: ReasoningEffortId('max') }
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual(selected)
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual(selected)

    dispose()
    await ctx.fiber.dispose()
  })

  it('routes a trivial greeting through the explicitly selected Sol conversational fast lane', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-6-sol', reasoningEffort: ReasoningEffortId('max') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'hola' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request',
      { turn: 1, step: 1, signal },
      () => Promise.resolve({
        provider: 'openai-codex',
        model: 'gpt-6-sol',
        reasoningEffort: ReasoningEffortId('max'),
      }),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('low'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('preserves explicit Sol selection during contextual conversational fast lane', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-6-sol', reasoningEffort: ReasoningEffortId('max') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'que quieres que hagamos' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request',
      { turn: 1, step: 1, signal },
      () => Promise.resolve({
        provider: 'openai-codex',
        model: 'gpt-6-sol',
        reasoningEffort: ReasoningEffortId('max'),
      }),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('low'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('restores an explicit Sol selector after its conversational fast turn', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selected = {
      provider: 'openai-codex',
      model: 'gpt-6-sol',
      reasoningEffort: ReasoningEffortId('high'),
    } as const
    const selection: ModelSelectionRef = {
      current: selected,
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'hola' }],
        },
      },
    ]
    const agent = { session: { events } } as unknown as Agent
    const signal = new AbortController().signal
    const seed: LlmCallConfig = { ...selected }

    await ctx.systemPrompt.assemble()
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('low'),
    })
    expect(selection.current).toEqual(selected)

    events.push(
      { type: 'turn/start', data: { turn: 2 } },
      {
        type: 'user/message',
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Analiza este problema con detalle.' }],
        },
      },
    )
    await ctx.systemPrompt.assemble()
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 2, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual(seed)
    expect(selection.current).toEqual(selected)

    dispose()
    await ctx.fiber.dispose()
  })

  it('preserves a directly selected GPT-6 Luna effort when the stored selection says medium', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('medium') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Analiza este problema con detalle.' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request',
      { turn: 1, step: 1, signal },
      () => Promise.resolve({
        provider: 'openai-codex',
        model: 'gpt-6-luna',
        reasoningEffort: ReasoningEffortId('medium'),
      }),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('medium'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('pins GPT-6 Luna tool acquisition to Max on the first step', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('medium') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request',
      { turn: 1, step: 1, signal },
      () => Promise.resolve({
        provider: 'openai-codex',
        model: 'gpt-6-luna',
        reasoningEffort: ReasoningEffortId('medium'),
      }),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('medium'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it.each(['gpt-5.6-luna', 'gpt-6-future', 'gpt-5.6-sol'])('plans and rescues with selected Codex %s while Luna Max executes', async (model) => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selected = { provider: 'openai-codex', model, reasoningEffort: ReasoningEffortId('max') }
    const selection: ModelSelectionRef = { current: selected, assembled: undefined }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const events: { type: string; data: unknown }[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Fix router.ts and run the tests.' }] } },
    ]
    const agent = { session: { events } } as unknown as Agent
    const signal = new AbortController().signal
    const request = (step: number): Promise<LlmCallConfig> => agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step, signal }, () => Promise.resolve(selected),
    )
    const worker = { provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') }
    try {
      await ctx.systemPrompt.assemble()
      await expect(request(1)).resolves.toEqual(selected)
      await expect(request(2)).resolves.toEqual(worker)
      for (const step of [2, 3]) events.push({
        type: 'tool/result',
        data: { turn: 1, step, error: { name: 'ToolError', code: 'TS2345' }, message: { role: 'tool', content: [{ type: 'text', text: 'TS2345 at router.ts' }] } },
      })
      await expect(request(4)).resolves.toEqual(selected)
      await expect(request(5)).resolves.toEqual(worker)
      for (const step of [4, 5]) events.push({
        type: 'tool/result',
        data: { turn: 1, step, message: { role: 'tool', content: [{ type: 'text', text: 'Tool succeeded after recovery.' }] } },
      })
      events.push({
        type: 'user/message',
        data: {
          source: { kind: 'team-message', messageId: 'selected-route-blocker', purpose: 'blocker' },
          content: [{ type: 'text', text: 'The specialist needs a new plan.' }],
        },
      })
      await expect(request(6)).resolves.toEqual(selected)
      await expect(request(7)).resolves.toEqual(worker)
    } finally {
      dispose()
      await ctx.fiber.dispose()
    }
  })

  it.each(['gpt-5.6-sol', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6-luna', 'custom-codex-model'])('hands selected Codex %s to the active Luna worker at Max', (model) => {
    expect(defaultExecutionHandoff({ provider: 'openai-codex', model })).toEqual({
      afterStep: 1,
      selection: { provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: ReasoningEffortId('max') },
    })
    expect(defaultExecutionHandoff({ provider: 'other', model })).toBeUndefined()
  })

  it('keeps selected older Luna for planning, then executes with the active worker route', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-5.6-luna', reasoningEffort: ReasoningEffortId('max') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Arregla test_jsonparse.py y ejecuta los tests.' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const seed: LlmCallConfig = {
      provider: 'openai-codex',
      model: 'gpt-5.6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    }
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-5.6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('keeps Sol/Astra on the first operational planning step, then hands execution to the worker route', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-6-astra', reasoningEffort: ReasoningEffortId('high') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Arregla router.ts y ejecuta los tests.' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const seed: LlmCallConfig = {
      provider: 'openai-codex',
      model: 'gpt-6-astra',
      reasoningEffort: ReasoningEffortId('high'),
    }
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual(seed)
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    })

    dispose()
    await ctx.fiber.dispose()
  })

  it('keeps the selected Max effort for a non-operational first step even when tools exist', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.tools(() => ({
      schemas: [{ name: 'read', description: 'read a file', parameters: { type: 'object' } }],
    }))
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-5.6-luna', reasoningEffort: ReasoningEffortId('max') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, defaultExecutionHandoff)
    const agent = {
      session: {
        events: [
          { type: 'turn/start', data: { turn: 1 } },
          {
            type: 'user/message',
            data: {
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Explícame por qué JSON usa comillas dobles.' }],
            },
          },
        ],
      },
    } as unknown as Agent
    const seed: LlmCallConfig = {
      provider: 'openai-codex',
      model: 'gpt-5.6-luna',
      reasoningEffort: ReasoningEffortId('max'),
    }
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual(seed)

    dispose()
    await ctx.fiber.dispose()
  })

  it('snapshots prompt variables and request routing together, then disposes both listeners', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = { current: undefined, assembled: undefined }
    const dispose = installModelSelection(ctx, selection)
    const agent = {} as Agent
    const seed: LlmCallConfig = { provider: 'seed', model: 'seed', temperature: 0.2 }
    const signal = new AbortController().signal

    expect((await ctx.systemPrompt.assemble()).variables).toEqual({})
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 0, signal }, () => Promise.resolve(seed),
    )).resolves.toBe(seed)

    selection.current = {
      provider: 'alpha',
      model: 'a1',
      reasoningEffort: ReasoningEffortId('high'),
    }
    expect((await ctx.systemPrompt.assemble()).variables).toMatchObject({ provider: 'alpha', model: 'a1' })
    selection.current = { provider: 'beta', model: 'b1' }
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 0, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'alpha',
      model: 'a1',
      reasoningEffort: ReasoningEffortId('high'),
      temperature: 0.2,
    })

    expect((await ctx.systemPrompt.assemble()).variables).toMatchObject({ provider: 'beta', model: 'b1' })
    const inherited: LlmCallConfig = {
      provider: 'alpha',
      model: 'a1',
      reasoningEffort: ReasoningEffortId('max'),
      temperature: 0.2,
    }
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(inherited),
    )).resolves.toEqual({ provider: 'beta', model: 'b1', temperature: 0.2 })

    dispose()
    expect((await ctx.systemPrompt.assemble()).variables).toEqual({})
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 2, step: 0, signal }, () => Promise.resolve(seed),
    )).resolves.toBe(seed)
    await ctx.fiber.dispose()
  })

  it('hands execution steps to the configured Luna route after the initial plan step', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const selection: ModelSelectionRef = {
      current: { provider: 'openai-codex', model: 'gpt-5.6-sol', reasoningEffort: ReasoningEffortId('high') },
      assembled: undefined,
    }
    const dispose = installModelSelection(ctx, selection, {
      afterStep: 1,
      selection: { provider: 'openai-codex', model: 'gpt-5.6-luna', reasoningEffort: ReasoningEffortId('high') },
    })
    const agent = { session: { events: [] } } as unknown as Agent
    const seed: LlmCallConfig = { provider: 'openai-codex', model: 'gpt-5.6-sol', reasoningEffort: ReasoningEffortId('high') }
    const signal = new AbortController().signal
    await ctx.systemPrompt.assemble()

    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual(seed)
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 1, step: 2, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual({
      provider: 'openai-codex',
      model: 'gpt-5.6-luna',
      reasoningEffort: ReasoningEffortId('high'),
    })
    await expect(agentEvents(ctx, agent).waterfall(
      'agent/request', { turn: 2, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toEqual(seed)

    dispose()
    await ctx.fiber.dispose()
  })
})
