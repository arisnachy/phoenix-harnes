import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Children, isValidElement, type ReactNode } from 'react'
import {
  greetingForHour, heroAttentionDetail, heroAttentionPrompt, preferredNameForHero, HeroAttentionList,
} from '../src/client/skeleton/EmptyHero.tsx'
import { adaptiveWelcome } from '../src/client/skeleton/adaptive-welcome.ts'

describe('greetingForHour', () => {
  it('uses the morning greeting before noon', () => {
    expect(greetingForHour(0)).toBe('Buenos días')
    expect(greetingForHour(11)).toBe('Buenos días')
  })

  it('uses the afternoon greeting from noon through 18:59', () => {
    expect(greetingForHour(12)).toBe('Buenas tardes')
    expect(greetingForHour(18)).toBe('Buenas tardes')
  })

  it('uses the evening greeting from 19:00 onward', () => {
    expect(greetingForHour(19)).toBe('Buenas noches')
    expect(greetingForHour(23)).toBe('Buenas noches')
  })
})


describe('preferredNameForHero', () => {
  it('uses the live profile name and trims presentation whitespace', () => {
    expect(preferredNameForHero('  Arisnachy  ')).toBe('Arisnachy')
    expect(preferredNameForHero('Ada')).toBe('Ada')
  })

  it('omits the name when the profile has none', () => {
    expect(preferredNameForHero(undefined)).toBeUndefined()
    expect(preferredNameForHero('   ')).toBeUndefined()
  })
})

describe('heroAttentionDetail', () => {
  it('prefers task-specific copy and keeps generic states useful', () => {
    const base = { id: 'a', revision: 'r1', taskId: 't', title: 'Task', at: '2026-09-29T16:00:00.000Z', score: 1 } as const
    expect(heroAttentionDetail({ ...base, kind: 'result', detail: '  Material change  ' })).toBe('Material change')
    expect(heroAttentionDetail({ ...base, kind: 'failure' })).toBe('Phoenix no pudo completar esta tarea.')
    expect(heroAttentionDetail({ ...base, kind: 'upcoming' })).toBe('Se acerca esta tarea.')
    expect(heroAttentionDetail({ ...base, kind: 'result' })).toBe('Hay un resultado nuevo.')
  })

  it('turns a clicked signal into an actionable Phoenix draft', () => {
    const base = { id: 'a', revision: 'r1', taskId: 't', title: 'PHOENIX main guard', at: '2026-09-29T16:00:00.000Z', score: 1 } as const
    expect(heroAttentionPrompt({
      ...base,
      kind: 'failure',
      detail: 'Falló en CI; localiza el bloqueo actual.',
    })).toContain('Encuentra la causa y ayúdame a resolverlo.')
    expect(heroAttentionPrompt({
      ...base,
      kind: 'result',
      detail: 'Hay un resultado nuevo.',
    })).toContain('qué requiere mi atención')
  })
})

describe('universal Phoenix start', () => {
  it('preserves the open-ended greeting and proactive, task-specific responses', () => {
    expect(greetingForHour(13)).toBe('Buenas tardes')
    expect(heroAttentionDetail({
      id: 'event', revision: 'r', taskId: 'task', title: 'Cualquier misión',
      at: '2026-10-18T00:00:00.000Z', score: 2, kind: 'result',
      detail: 'El resultado de esta misión está listo.',
    })).toContain('resultado')
  })
})

describe('neutral, universal hero architecture', () => {
  it('does not embed permanent domain buttons or domain-specific callbacks', () => {
    const source = readFileSync(new URL('../src/client/skeleton/EmptyHero.tsx', import.meta.url), 'utf8')
    expect(adaptiveWelcome(13, []).subtitle).toBe('Me alegra verte. Podemos retomar tus tareas o comenzar algo nuevo.')
    expect(source).not.toContain('onResearchSelect')
    expect(source).not.toContain('onGameSelect')
    expect(source).not.toContain('Investigación APA 7')
    expect(source).not.toContain('Investigación Vancouver')
    expect(source).not.toContain('Artículo científico')
    expect(source).not.toContain('Personalizar portada')
  })
})


describe('balanced commemorative ornaments', () => {
  it('uses restrained mirrored motifs without the old science circuit sticker', () => {
    for (const name of ['world-11-10-45.svg', 'fallback-science.svg', 'fallback-health.svg', 'fallback-patriotic.svg']) {
      const svg = readFileSync(new URL('../../../../apps/web/public/assets/celebrations/' + name, import.meta.url), 'utf8')
      expect(svg).toContain('translate(83 366)')
      expect(svg).toContain('translate(429 366) scale(-1 1)')
      expect(svg).not.toContain('<rect')
      expect(svg).not.toContain('M42 410')
    }
  })
})

it('renders separate stable keys for two revisions of the same resident review', () => {
  const item = { id: 'resident:finix-finding', taskId: 'resident', revision: 'a', kind: 'result' as const,
    title: 'Finix review', detail: 'First', at: '2027-01-01T04:00:00Z', score: 105 }
  const view = HeroAttentionList({ attention: [item, { ...item, revision: 'b', detail: 'Second' }] })
  if (!isValidElement<{ children?: ReactNode }>(view)) throw Error('Missing hero review list')
  const keys = Children.toArray(view.props.children).map(child => isValidElement(child) ? child.key : null)
  expect(keys).toHaveLength(2)
  expect(new Set(keys).size).toBe(2)
})
