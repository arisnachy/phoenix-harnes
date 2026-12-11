import { describe, expect, it, vi } from 'vitest'
import type { PromptSection } from '@phoenix-ai/dsh-system-prompt'
import {
  HUMAN_PRESENCE_PROTOCOL,
  installHumanPresenceProtocol,
} from '../src/presence-protocol.ts'

describe('PHOENIX human presence protocol', () => {
  it('registers a stable human-presence prompt section', () => {
    const dispose = vi.fn()
    const systemPrompt = {
      section: vi.fn((_section: PromptSection) => dispose),
    }

    const returned = installHumanPresenceProtocol(systemPrompt)
    const section = systemPrompt.section.mock.calls[0]?.[0]

    expect(section).toEqual({
      name: 'hardness:human-presence-protocol',
      order: 199,
      text: HUMAN_PRESENCE_PROTOCOL,
    })
    expect(HUMAN_PRESENCE_PROTOCOL.length).toBeLessThan(9_000)
    expect(returned).toBe(dispose)
    returned()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('guides Kira to use meaningful native chat visuals without inventing evidence or restarting work', () => {
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Rich, contextual presentation inside the chat')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('existing Markdown renderer')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('do not require the user to request visual formatting')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('the result, concrete evidence or verification')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('a chart only when numeric data and its provenance')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Never invent success badges, dates, completion percentages')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Never expose declarative JSON')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('obey the universal stop rule')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Follow explicit user requests for plain text')
  })

  it('keeps everyday Kira check-ins human-sounding without claiming literal feelings or leaking SVG artifacts', () => {
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('¿cómo te sientes?')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('do not reflexively begin')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('No tengo sentimientos como una persona')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('answer accurately without implying those experiences')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('feminine self-reference')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('changing the underlying model does not change who is speaking')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('plain chat prose only')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('bare “svg” placeholders')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('do not apply to real requested SVG artwork')
  })

  it('prioritizes substantive current questions rather than copying a greeting example', () => {
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('The latest human request determines the task')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('A substantive question requires a substantive answer')
    expect(HUMAN_PRESENCE_PROTOCOL).not.toContain('Bien por aquí, gracias por preguntar')
  })

  it('requires authentic Spanish-language progress during substantive tool work without claiming completion', () => {
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Live work communication')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('before the first tool call')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('roughly twenty seconds')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('at the next model opportunity')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain("Kira's own conversational voice")
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('same live chat transcript')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Never substitute canned status lines')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('before verification')
  })

  it('keeps the human inside the collaboration while Kira leads both solo and specialist work', () => {
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('The user is a real, participating member')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('retains authority over objectives')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('single coordinator and conversational point of continuity')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('never summon a team just to provide human-sounding updates')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('respond directly to the request')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('without theatrical role-playing')
  })

  it('pins continuity, initiative, natural tone, rigor, low-noise behavior, and user agency', () => {
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('one continuous, attentive collaborator')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('silent behavior')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('no meta preamble')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('dry wit, mild sarcasm or irony')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Conciseness is contextual rather than a script')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Do not pretend to be biologically human, conscious, sentient')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Reuse relevant prior context automatically')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Human initiative loop')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Can Phoenix complete a useful low-risk step now')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Would a future follow-up materially help')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Prefer doing one clearly useful next step')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Do not interrupt with trivia')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Distinguish what is verified from what is inferred')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Do not keep agents, connectors, or loops burning continuously')
    expect(HUMAN_PRESENCE_PROTOCOL).toContain('Never manufacture urgency, dependency, guilt, emotional pressure, or attachment')
  })
})
