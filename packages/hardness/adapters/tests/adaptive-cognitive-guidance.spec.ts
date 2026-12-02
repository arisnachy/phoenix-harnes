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

describe('automatic cognitive receipt projection and operation discovery', () => {
  it('reports canonical current-turn outcomes without the model requesting receipts', () => {
    const events = [
      { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
      { type: 'tool/call', seq: 1, time: 110, data: { callId: 'old', name: 'phoenix_cognitive_execute' } },
      { type: 'tool/result', seq: 2, time: 120, data: { message: { source: { callId: 'old' }, content: [{ type: 'text', text: 'old-secret' }] } } },
      { type: 'turn/start', seq: 3, time: 130, data: { turn: 2 } },
      { type: 'tool/call', seq: 4, time: 140, data: { callId: 'current', name: 'phoenix_cognitive_execute' } },
      { type: 'tool/result', seq: 5, time: 150, data: { message: { source: { callId: 'current' }, content: [{ type: 'text', text: 'private-payload' }] } } },
      { type: 'tool/call', seq: 6, time: 160, data: { callId: 'failed', name: 'read' } },
      { type: 'tool/result', seq: 7, time: 170, data: { message: { source: { callId: 'failed' }, content: [{ type: 'text', isError: true }] } } },
    ]
    const result = render('What should we do next?', { agent: agent({ events }) }, false)
    expect(result).toContain('returned=1, errors=1, unresolved=0, cognitive returns=1')
    expect(result).not.toContain('private-payload')
    expect(result).not.toContain('old-secret')
    expect(result).toContain('not proof of an external effect')
  })

  it('makes deterministic operations discoverable without fresh workers', () => {
    expect(render('Revisar las dependencias del proyecto.', {}, false)).toContain('phoenix_cognitive_execute schedule')
    expect(render('Verifica el estado del sistema.', {}, false)).toContain('phoenix_cognitive_execute observe')
    expect(render('Use deterministic checks.', {}, false)).not.toContain('phoenix_cognitive_execute solve')
    expect(render('Use deterministic checks.')).toContain('phoenix_cognitive_execute solve')
  })

  it('recognizes Spanish infinitives and reported conflicts', () => {
    const result = render('Arreglar los bloqueos y verificar los conflictos.')
    expect(result).toContain('Verify requested changes against fresh evidence')
    expect(result).toContain('Diagnose the reported failure from evidence')
  })
})
