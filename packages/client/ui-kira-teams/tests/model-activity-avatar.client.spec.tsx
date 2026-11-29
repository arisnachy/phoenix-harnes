import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import {
  ModelActivityAvatar,
  ModelEngineBadge,
  modelEngineMark,
  modelEngineFamily,
  agentAvatarKind,
  modelAvatarKind,
  portraitSrcForKind,
} from '../src/client/ModelActivityAvatar.tsx'
import { KIRA_COMIC_PORTRAITS } from '../src/client/KiraComicPortraits.ts'
import { LIVING_TEAM_KINDS } from '../src/client/team-customization.ts'
import { KIRA_MODERN_STILL_PORTRAITS } from '../src/client/KiraModernStillPortraits.ts'
import { engineProviderMark } from '../src/client/model-provider-mark.ts'

describe('modelAvatarKind', () => {
  it.each([
    ['gpt-5.6-sol', 'sol'],
    ['GPT-5.6-LUNA', 'luna'],
    ['gpt-5.6-terra', 'terra'],
    ['another-model', 'generic'],
    [undefined, 'generic'],
  ] as const)('maps %s to %s', (model, expected) => {
    expect(modelAvatarKind(model)).toBe(expected)
  })
})

describe('model engine glyphs', () => {
  it('distinguishes an observed Sol from an observed Luna without guessing unknown routes', () => {
    expect(modelEngineMark('gpt-6.1-sol')).toBe('☀')
    expect(modelEngineMark('gpt-6-luna')).toBe('☾')
    expect(modelEngineMark('gpt-6-luna-max')).toBe('☾')
    expect(modelEngineMark('gpt-6-astra')).toBe('★')
    expect(modelEngineMark('deepseek-v4', 'deepseek')).toBe('ϟ')
    expect(modelEngineMark('nexus-auto', 'phoenix-nexus')).toBe('✦')
    expect(modelEngineMark('some-other-model')).toBeUndefined()
    expect(modelEngineFamily('gpt-6-luna', 'openai-codex')).toBe('luna')
    expect(modelEngineFamily('gpt-6-astra', 'openai-codex')).toBe('astra')
    expect(modelEngineFamily('some-other-model')).toBeUndefined()
    expect(modelEngineMark(undefined)).toBeUndefined()
  })

  it('shows a lunar symbol beside a real worker portrait only when its model is known', () => {
    const luna = ModelActivityAvatar({ kind: 'atlas', model: 'gpt-6-luna',
      modelProvider: 'openai-codex', activity: undefined, running: true, pending: false })
    const markers = Children.toArray(luna.props.children)
      .filter(isValidElement<Record<string, unknown> & { children?: ReactNode }>)
    expect(markers.find(child => child.props['data-engine-model'] === 'gpt-6-luna')?.props).toMatchObject({
      'data-engine-mark': '☾', 'data-engine-family': 'luna',
    })
    const badge = markers.find(child => child.props['data-engine-model'] === 'gpt-6-luna')
    const badgeContents = Children.toArray(badge?.props.children).filter(isValidElement<Record<string, unknown>>)
    expect(badgeContents.some(child => child.type === 'svg')).toBe(true)
    expect(badgeContents.some(child => child.type === 'span')).toBe(true)

    const unknown = ModelActivityAvatar({ kind: 'atlas', activity: undefined, running: true, pending: false })
    expect(Children.toArray(unknown.props.children).filter(isValidElement<Record<string, unknown>>)
      .some(child => child.props['data-engine-mark'] !== undefined)).toBe(false)
  })
})

  it('marks only the ORIÓN synthetic engine with the belt and keeps real providers honest', () => {
    const orion = ModelEngineBadge({ model: 'nexus-auto', provider: 'phoenix-nexus', placement: 'header' })
    expect(orion?.props['data-provider-mark']).toBe('orion')
    expect(orion?.props['data-engine-mark']).toBe('✦')
    expect(orion?.props['aria-label']).toContain('ORIÓN')

    const real = ModelEngineBadge({ model: 'gpt-6-luna', provider: 'openai-codex', placement: 'header' })
    expect(real?.props['data-provider-mark']).not.toBe('orion')
    expect(real?.props['data-engine-mark']).toBe('☾')
    const unknown = ModelEngineBadge({ model: 'other-llm', provider: 'unrecognized-provider' })
    expect(unknown?.props['data-provider-mark']).toBeUndefined()
    expect(unknown?.props['aria-label']).not.toContain('ORIÓN')
  })

describe('agentAvatarKind', () => {
  it('keeps the exact approved 20-portrait roster aligned with the visible KIRA codename', () => {
    expect(agentAvatarKind('c1')).toBe('vega')
    expect(agentAvatarKind('c2')).toBe('eclipse')
  })
})

describe('portraitSrcForKind', () => {
  it('resolves model aliases to stable bundled KIRA portraits', () => {
    expect(portraitSrcForKind('sol')).toBe(portraitSrcForKind('solaria'))
    expect(portraitSrcForKind('luna')).toBe(portraitSrcForKind('eclipse'))
    expect(portraitSrcForKind('terra')).toBe(portraitSrcForKind('senda'))
    expect(portraitSrcForKind('generic')).toBe(portraitSrcForKind('lyra'))
    expect(portraitSrcForKind('sol')).toMatch(/^data:image\/webp;base64,/)
  })
})

describe('ModelActivityAvatar', () => {
  it('renders a real standalone portrait img instead of a shared sprite wrapper', () => {
    const element: ReactElement<Record<string, unknown> & { children?: ReactNode }> = ModelActivityAvatar({
      agentId: 'c1',
      activity: { model: 'gpt-5.6-luna', phase: 'running-tools' },
      running: true,
      pending: false,
    })
    const children = Children.toArray(element.props.children).filter(isValidElement<Record<string, unknown>>)
    const image = children.find((child: { props?: Record<string, unknown> }) =>
      child?.props?.['data-agent-portrait-image'] === true)
    const vectorPortrait = children.find((child: { props?: Record<string, unknown> }) =>
      child?.props?.['data-agent-portrait'] === true)

    expect(element.props['data-avatar']).toBe('vega')
    expect(image).toBeDefined()
    expect(image?.type).toBe('img')
    expect(image?.props.src).toBe(portraitSrcForKind('vega'))
    expect(image?.props.src).toMatch(/^data:image\/webp;base64,/)
    expect(vectorPortrait).toBeUndefined()
  })

  it.each([
    ['preparing', 'preparing', 'running'],
    ['running-tools', 'running-tools', 'running'],
    ['verifying', 'verifying', 'running'],
    ['idle', 'idle', 'ready'],
  ] as const)(
    'exposes %s as work-status metadata without animating the portrait',
    (inputPhase, expectedPhase, expectedState) => {
      const element: ReactElement<Record<string, unknown> & { children?: ReactNode }> = ModelActivityAvatar({
        agentId: 'c2',
        activity: { model: 'gpt-5.6-luna', phase: inputPhase },
        running: true,
        pending: false,
      })
      expect(element.props).toMatchObject({
        'data-avatar': 'eclipse',
        'data-phase': expectedPhase,
        'data-state': expectedState,
      })
    },
  )

  it('renders a fixed sharp Kira image even when legacy callers request a pose', () => {
    const element = ModelActivityAvatar({ kind: 'kira', activity: undefined,
      running: false, pending: false, ready: true, pose: 'up', speaking: true })
    const children = Children.toArray(element.props.children).filter(isValidElement<Record<string, unknown>>)
    const portraits = children.filter(child => child.props['data-agent-portrait-image'] === true)
    expect(element.props['data-avatar']).toBe('kira')
    expect(element.props['data-avatar-pose']).toBeUndefined()
    expect(portraits).toHaveLength(1)
    expect(portraits[0]?.props.src).toBe(portraitSrcForKind('kira'))
    expect(children).toHaveLength(3) // static border, single portrait, small status dot
    expect(children.every(child => typeof child.type === 'string')).toBe(true)
  })

  it('keeps ready, pending and completed avatars alive without losing identity', () => {
    const ready: ReactElement<Record<string, unknown> & { children?: ReactNode }> = ModelActivityAvatar({
      kind: 'argo', activity: undefined, running: false, pending: false, ready: true,
    })
    const done = ModelActivityAvatar({
      agentId: 'c1',
      activity: { model: 'gpt-5.6-sol', phase: 'verifying' },
      running: false,
      pending: false,
    })
    const pending = ModelActivityAvatar({
      agentId: 'c2',
      activity: { model: 'gpt-5.6-terra', phase: 'running-tools' },
      running: true,
      pending: true,
    })
    const fallback = ModelActivityAvatar({ activity: undefined, running: true, pending: false })

    expect(ready.props).toMatchObject({ 'data-avatar': 'argo', 'data-phase': 'idle', 'data-state': 'ready' })
    expect(done.props).toMatchObject({ 'data-avatar': 'vega', 'data-phase': 'idle', 'data-state': 'done' })
    expect(pending.props).toMatchObject({ 'data-avatar': 'eclipse', 'data-phase': 'running-tools', 'data-state': 'pending' })
    expect(fallback.props).toMatchObject({ 'data-avatar': 'generic', 'data-phase': 'preparing' })
  })
})

describe('Kira lead identity', () => {
  it('uses Kira\'s exclusive portrait instead of Aurora\'s', () => {
    expect(portraitSrcForKind('kira')).toBe(KIRA_MODERN_STILL_PORTRAITS.kira)
    expect(portraitSrcForKind('kira')).toMatch(/^data:image\/webp;base64,/)
    expect(portraitSrcForKind('kira')).not.toBe(portraitSrcForKind('aurora'))
  })
})

describe('approved 21 modern static characters', () => {
  it('bundles one independent high-resolution still portrait per team identity', () => {
    const portraits = Object.values(KIRA_MODERN_STILL_PORTRAITS)
    expect(portraits).toHaveLength(21)
    expect(new Set(portraits).size).toBe(21)
    expect(portraits.every(portrait => portrait.startsWith('data:image/webp;base64,'))).toBe(true)
    expect(portraits.every(portrait => portrait.length > 2000)).toBe(true)
    for (const kind of Object.keys(KIRA_MODERN_STILL_PORTRAITS) as Array<keyof typeof KIRA_MODERN_STILL_PORTRAITS>) {
      expect(portraitSrcForKind(kind)).toBe(KIRA_MODERN_STILL_PORTRAITS[kind])
    }
  })
})

describe('Nexus observed provider icons', () => {
  it('shows the actual provider on all observed non-Codex team models', () => {
    for (const provider of ['openai-codex', 'openrouter', 'deepseek', 'nvidia',
      'anthropic', 'google', 'ollama', 'opencode', 'qwen']) {
      expect(engineProviderMark(provider)?.path.length).toBeGreaterThan(20)
    }
    expect(engineProviderMark('custom-provider')).toBeUndefined()
    const badge = ModelEngineBadge({ model: 'deepseek-v4', provider: 'deepseek', placement: 'header' })
    expect(badge?.props['data-provider-mark']).toBe('deepseek')
    expect(badge?.props['data-engine-model']).toBe('deepseek-v4')
  })
})

describe('bundled comic portraits', () => {
  it('ships distinct comic portraits for every team member without browser storage', () => {
    expect(Object.keys(KIRA_COMIC_PORTRAITS).sort()).toEqual([...LIVING_TEAM_KINDS].sort())
    expect(new Set(Object.values(KIRA_COMIC_PORTRAITS)).size).toBe(21)
    for (const kind of LIVING_TEAM_KINDS) {
      const portrait = portraitSrcForKind(kind, 'comic')
      expect(portrait).toBe(KIRA_COMIC_PORTRAITS[kind])
      expect(portrait).toMatch(/^data:image\/webp;base64,UklGR/)
      expect(portrait).not.toBe(portraitSrcForKind(kind))
    }
    expect(portraitSrcForKind('sol', 'comic')).toBe(portraitSrcForKind('solaria', 'comic'))
  })
})
