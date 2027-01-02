import { describe, expect, it } from 'vitest'
import type { Agent } from '@phoenix-ai/dsh-agent'
import {
  installAdaptiveCognitiveGuidance,
  renderAdaptiveCognitiveGuidance,
  type AdaptiveCognitiveAssembly,
  type AdaptiveCognitiveSection,
} from '../src/adaptive-cognitive-guidance.ts'

function agent(options: {
  readonly provider?: string
  readonly sessionProvider?: string
  readonly origin?: 'subagent'
  readonly delegationDepth?: number
  readonly events?: readonly unknown[]
} = {}): Pick<Agent, 'options' | 'session'> {
  const session = {
    header: {
      origin: options.origin,
      delegationDepth: options.delegationDepth,
    },
    events: options.events ?? [],
    requestContext: () => options.sessionProvider === undefined
      ? undefined
      : { provider: options.sessionProvider, model: 'test-model' },
  } as unknown as Agent['session']
  return { options: options.provider === undefined ? {} : { provider: options.provider }, session }
}

function render(
  incomingUserText: string,
  extra: Omit<AdaptiveCognitiveAssembly, 'incomingUserText'> = {},
  cognitiveExecutionAvailable = true,
): string {
  return renderAdaptiveCognitiveGuidance({ incomingUserText, ...extra }, cognitiveExecutionAvailable)
}

describe('adaptive cognitive-execution guidance', () => {
  it('scales planning without sending greetings through expert review', () => {
    expect(render('Hola')).toBe('')
    expect(render('Revisa los resultados pendientes')).toContain('FAST:')
    expect(render('Implementa una agenda')).toContain('STANDARD:')
    const deep = render('Haz una revisión independiente del plan de migración')
    expect(deep).toContain('DEEP:')
    expect(deep).toContain('phoenix-egm')
    expect(deep).toContain('Never claim a review that did not run')
  })

  it('offers one bounded follow-up for pending checks only', () => {
    expect(render('Revisa los resultados pendientes')).toContain('one visible read-only follow-up')
    expect(render('Lee el correo de hoy')).not.toContain('phoenix_task_create')
  })

  it('routes website creation to native canvas and preserves source-only intent', () => {
    expect(render('crea una página web profesional')).toContain('phoenix_canvas')
    expect(render('crea una página web profesional')).toContain('purpose=website')
    expect(render('crea una página web profesional')).toContain('desktop and mobile')
    expect(render('crea una página web profesional')).toContain('local image_generation')
    expect(render('crea una web solo código')).not.toContain('phoenix_canvas')
    expect(render('usa el MCP de diseño')).toContain('connector_list')
  })

  it('guides ordinary functional mini-apps without redirecting charts, workflows or website production', () => {
    for (const requestProvider of ['phoenix-local', 'openai-codex']) {
      const guide = render('Build an interactive finance simulator with editable assumptions.', { requestProvider })
      expect(guide).toContain('purpose=mini-app')
      expect(guide).toContain('interactive=true')
      expect(guide).toContain('locally recomputed')
      expect(guide).not.toContain('purpose=website')
    }
    for (const text of ['Haz un gráfico interactivo de ventas.', 'Crea un flujograma interactivo.', 'Calcula el interés de 100.']) {
      expect(render(text)).not.toContain('purpose=mini-app')
    }
  })
  it('renders brief grounding and verification guidance for a substantive local edit', () => {
    const result = render('Update the workspace config and verify the build.', {
      requestProvider: 'phoenix-local',
    })

    expect(result).toContain('Use the narrowest authorized source')
    expect(result).toContain('Verify changes with fresh evidence')
    expect(result).toContain('keep evidence reads small')
    expect(result.length).toBeLessThan(500)
  })

  it('uses the resolved request provider before the session and agent routes', () => {
    const result = render('Inspect the current workspace file.', {
      requestProvider: 'openai-codex',
      agent: agent({ provider: 'phoenix-local', sessionProvider: 'phoenix-local' }),
    })

    expect(result).toContain('inspect only relevant evidence')
    expect(result).not.toContain('keep each read or search small')
  })

  it('falls back from session route to the agent route when request routing is absent', () => {
    const sessionRoute = render('Inspect the current workspace file.', {
      agent: agent({ provider: 'openai-codex', sessionProvider: 'phoenix-local' }),
    })
    const agentRoute = render('Inspect the current workspace file.', {
      agent: agent({ provider: 'phoenix-local' }),
    })

    expect(sessionRoute).toContain('keep evidence reads small')
    expect(agentRoute).toContain('keep evidence reads small')
  })

  it('uses the last direct user message in the active turn when assembly text is absent', () => {
    const result = renderAdaptiveCognitiveGuidance({
      agent: agent({ events: [
        { type: 'turn/start', data: { turn: 3 } },
        { type: 'user/message', data: {
          source: { kind: 'user' }, content: [
            { type: 'image', data: 'ignored attachment' },
            { type: 'text', text: 'Fix the broken workspace test.' },
          ],
        } },
      ] }),
    }, true)

    expect(result).toContain('Diagnose the reported failure from evidence')
    expect(result).toContain('Verify requested changes against fresh evidence')
  })

  it('adds recovery only for a failure inside the current turn', () => {
    const currentFailure = agent({ events: [
      { type: 'turn/start', data: { turn: 4 } },
      { type: 'tool/result', data: {
        turn: 4,
        error: { name: 'Error', code: 'READ_FAILED' },
        message: { content: [{ type: 'tool-result', isError: true }] },
      } },
    ] })
    const previousFailure = agent({ events: [
      { type: 'turn/start', data: { turn: 3 } },
      { type: 'tool/result', data: {
        turn: 3,
        error: { name: 'Error', code: 'READ_FAILED' },
        message: { content: [{ type: 'tool-result', isError: true }] },
      } },
      { type: 'turn/end', data: { turn: 3, reason: { kind: 'error' } } },
      { type: 'turn/start', data: { turn: 4 } },
    ] })
    const toolFlagFailure = agent({ events: [
      { type: 'turn/start', data: { turn: 4 } },
      { type: 'tool/result', data: {
        turn: 4,
        message: { content: [{ type: 'tool-result', isError: true }] },
      } },
    ] })
    const successfulTool = agent({ events: [
      { type: 'turn/start', data: { turn: 4 } },
      { type: 'tool/result', data: {
        turn: 4,
        message: { content: [{ type: 'tool-result', isError: false }] },
      } },
    ] })
    const assistantFailure = agent({ events: [
      { type: 'turn/start', data: { turn: 4 } },
      { type: 'assistant/chunk', data: {
        turn: 4,
        step: 1,
        chunk: { type: 'finish', reason: { kind: 'error', failure: { message: 'failed', code: 'FAILED' } } },
      } },
    ] })
    const assistantSuccess = agent({ events: [
      { type: 'turn/start', data: { turn: 4 } },
      { type: 'assistant/chunk', data: {
        turn: 4,
        step: 1,
        chunk: { type: 'finish', reason: { kind: 'stop' } },
      } },
    ] })

    expect(render('Check this workspace file.', { agent: currentFailure })).toContain('A current-turn operation failed')
    expect(render('Check this workspace file.', { agent: previousFailure })).not.toContain('current-turn operation failed')
    expect(render('Check this workspace file.', { agent: toolFlagFailure })).toContain('A current-turn operation failed')
    expect(render('Check this workspace file.', { agent: successfulTool })).not.toContain('current-turn operation failed')
    expect(render('Check this workspace file.', { agent: assistantFailure })).toContain('A current-turn operation failed')
    expect(render('Check this workspace file.', { agent: assistantSuccess })).not.toContain('current-turn operation failed')
  })

  it('selects only the matching brief local guidance and adapts recovery to current failure state', () => {
    const local = { requestProvider: 'phoenix-local' }
    const facts = render('What is the latest price?', local)
    const verification = render('Create a poem.', local)
    const diagnosis = render('Debug this issue.', local)
    const prior = render('Find a previous case.', local)
    const failed = render('Debug this issue.', {
      ...local,
      agent: agent({ events: [
        { type: 'turn/start', data: { turn: 4 } },
        { type: 'assistant/chunk', data: {
          turn: 4,
          step: 1,
          chunk: { type: 'finish', reason: { kind: 'error', failure: { message: 'failed', code: 'FAILED' } } },
        } },
      ] }),
    })
    const experiment = render('Run an offline prompt experiment on one candidate.', local)

    expect(facts).toContain('Use the narrowest authorized source')
    expect(facts).not.toContain('Verify changes')
    expect(verification).toContain('Verify changes with fresh evidence')
    expect(verification).not.toContain('Use the narrowest authorized source')
    expect(diagnosis).toContain('Diagnose the failure from evidence before a bounded different attempt')
    expect(failed).toContain('On a current-turn failure, inspect its result')
    expect(prior).toContain('Search prior cases only when needed')
    expect(experiment).toContain('operation "experiment"')
  })

  it('keeps prior-case search and prompt exploration conditional on explicit intent', () => {
    const prior = render('Find our previous verified fix for this same issue.')
    const explore = render('Explore two prompt strategies for this task.')
    const routine = render('Summarize the paragraph I pasted.')

    expect(prior).toContain('search a scoped prior case')
    expect(explore).toContain('phoenix_cognitive_execute')
    expect(explore).toContain('operation "optimize"')
    expect(explore).toContain('request.explore.strategies')
    expect(explore).toContain('If offered')
    expect(routine).toBe('')
  })

  it('keeps optional tool guidance out when subagents are unavailable', () => {
    const explore = render('Explore two prompt strategies for this task.', {}, false)
    const recovery = render('Recover context from prior source fragments.', {}, false)
    const experiment = render('Run an offline prompt experiment on one candidate.', {}, false)
    const general = render('Update the workspace config.', {}, false)

    expect(explore).toBe('')
    expect(recovery).not.toContain('phoenix_cognitive_execute')
    expect(experiment).not.toContain('phoenix_cognitive_execute')
    expect(general).toContain('Verify requested changes against fresh evidence')
    expect(general).not.toContain('phoenix_cognitive_execute')
  })

  it('keeps context-recovery analysis and single-candidate experiments conditional', () => {
    const recovery = render('Recover context from the prior source fragments and decisions.')
    const experiment = render('Run an offline prompt experiment on one candidate with held-out cases.')

    expect(recovery).toContain('operation "analyze"')
    expect(recovery).toContain('preserve source IDs')
    expect(experiment).toContain('operation "experiment"')
    expect(experiment).toContain('one authored candidate')
    expect(experiment).toContain('operation "optimize"')
    expect(experiment).toContain('separate training cases')
  })

  it('keeps local guidance materially shorter and limits prompt exploration to prompt strategies', () => {
    const request = 'Recover context from source fragments and compare two prompt strategies.'
    const local = render(request, { requestProvider: 'phoenix-local' })
    const cloud = render(request, { requestProvider: 'openai-codex' })

    expect(local.length).toBeLessThan(cloud.length * 0.75)
    expect(render('Explore the city.')).toBe('')
    expect(render('Compara dos estrategias de prompt.')).toContain('request.explore.strategies')
  })

  it('omits the section for social, contextual, and worker turns', () => {
    const worker = agent({ origin: 'subagent' })
    const delegated = agent({ delegationDepth: 1 })

    expect(render('hola')).toBe('')
    expect(render('What should we do next?')).toBe('')
    expect(render('Fix the workspace test.', { agent: worker })).toBe('')
    expect(render('Fix the workspace test.', { agent: delegated })).toBe('')
  })

  it('registers the same dynamic section name and order with an exact disposer', () => {
    let registered: AdaptiveCognitiveSection | undefined
    let disposed = false
    const dispose = installAdaptiveCognitiveGuidance({
      section(section) {
        registered = section
        return () => { disposed = true }
      },
    }, true)

    expect(registered?.name).toBe('phoenix:cognitive-execution')
    expect(registered?.order).toBe(157)
    expect(registered?.text({ incomingUserText: 'Create a workspace report.' })).toContain('Verify requested changes')
    dispose()
    expect(disposed).toBe(true)
  })
})

it('activates review for constrained optimization without affecting small talk', () => {
  for (const provider of ['phoenix-local', 'cloud']) {
    const guide = render('Restricciones: A1 no puede ir en N1. Calcula el mínimo exacto.', { requestProvider: provider })
    expect(guide).toContain('phoenix-egm')
    expect(guide).toContain('strict output')
    expect(render('hola', { requestProvider: provider })).not.toContain('phoenix-egm')
  }
})

it('routes learning, durable goals and MCP discovery without starting work on greetings', () => {
  const guide = render('Aprende a usar los MCP cada día en segundo plano', { requestProvider:'phoenix-local' })
  for (const tool of ['tool_search','phoenix_skill_learn','phoenix_task_list','phoenix_task_create']) expect(guide).toContain(tool)
  expect(render('hola')).not.toContain('phoenix_task_create')
})

it('uses spelling hints only for planning and keeps literal input intact', () => {
  const result = render('arregalr el modleo y el tecaldo')
  expect(result).toContain('arreglar, modelo, teclado')
  expect(result).toContain('STANDARD:')
  expect(result).toContain('acceptance test')
  expect(render('no arregalr el modleo')).not.toContain('Possible spelling')
  expect(render('arregalr C:/modleo')).not.toContain('Possible spelling')
  expect(render('arregalr el modleo solo json')).not.toContain('Possible spelling')
})

it('selects current, creative, physical and counterexample checks without bloating greetings', () => {
  expect(render('¿Qué hora es?')).toContain('timezone')
  expect(render('¿Cuál es el clima hoy?')).toContain('freshness')
  expect(render('Dame ideas para un icono')).toContain('same symbol or solution')
  expect(render('Dame propuestas originales')).toContain('unless the user requires that motif')
  expect(render('Hola')).not.toContain('same symbol or solution')
  expect(render('Diseña tres variantes originales')).toContain('cosmetic duplicates')
  expect(render('Revisa mi enchufe')).toContain('sensor reading')
  expect(render('Arregla el problema de conexión')).toContain('competing cause')
  expect(render('Hola')).toBe('')
})
