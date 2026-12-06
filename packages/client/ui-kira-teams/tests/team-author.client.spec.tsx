// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setTeamAvatarStyle } from '../src/client/FinixFriends.tsx'
import { TeamAuthor } from '../src/client/TeamAuthor.tsx'
import { portraitSrcForKind } from '../src/client/ModelActivityAvatar.tsx'

afterEach(cleanup)
const t = () => 'Coordination / orchestration'

describe('Kira actual model badge', () => {
  it.each([
    ['gpt-6-sol', '☀', 'Sol'], ['gpt-6-luna', '☾', 'Luna'], ['gpt-6-astra', '★', 'Astra'],
    ['deepseek-v4-flash', 'ϟ', 'deepseek-v4-flash'],
  ])('shows the exact %s beside the unchanged Kira portrait', (model, icon, label) => {
    const { container } = render(<TeamAuthor t={t} provenance={{ provider: 'openai-codex', model }} />)
    const badge = screen.getByLabelText(new RegExp(`openai-codex · ${model}`))
    expect(badge.getAttribute('data-engine-model')).toBe(model)
    expect(badge.getAttribute('data-engine-mark')).toBe(icon)
    expect(badge.textContent).toContain(model)
    expect(badge.getAttribute('aria-label')).toBe(`${label} · openai-codex · ${model}`)
    expect(badge.parentElement?.getAttribute('data-team-author')).toBe('kira')
    expect(badge.closest('[data-avatar]')).toBeNull()
    expect(container.querySelector('[data-team-audience="user"]')).toBeTruthy()
    expect(container.querySelector('[data-team-audience="internal"]')).toBeNull()
    expect(container.querySelectorAll('[data-engine-model]')).toHaveLength(1)
    expect(container.querySelector('[data-agent-portrait-image]')?.getAttribute('src')).toBe(portraitSrcForKind('kira'))
  })
  it.each(['gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra'])('keeps a non-Codex %s in the other-provider family', (model) => {
    render(<TeamAuthor t={t} provenance={{ provider: 'custom-provider', model }} />)
    const badge = screen.getByLabelText(`${model} · custom-provider · ${model}`)
    expect(badge.textContent).toContain(model)
    expect(badge.getAttribute('data-engine-family')).toBe('other')
    expect(badge.getAttribute('data-provider-mark')).not.toBe('orion')
  })
  it('switches the visual header to Finix without changing its real model or runtime identity', () => {
    const provenance = { provider: 'openai-codex', model: 'gpt-6-sol' }
    const { container } = render(<TeamAuthor t={t} provenance={provenance} />)
    expect(screen.getByText('Kira')).toBeTruthy()
    try {
      act(() => { setTeamAvatarStyle('finix') })
      expect(screen.getByText('Finix')).toBeTruthy()
      expect(screen.queryByText('Kira')).toBeNull()
      expect(container.querySelector('[data-team-author]')?.getAttribute('data-team-author')).toBe('kira')
      expect(screen.getByLabelText('Sol · openai-codex · gpt-6-sol')).toBeTruthy()
    } finally {
      act(() => { setTeamAvatarStyle('kira') })
      window.localStorage.removeItem('phoenix.team.avatar-style.default.v1')
    }
  })
  it('does not invent a model for output without provenance', () => {
    const { container, rerender } = render(<TeamAuthor t={t} />)
    expect(container.querySelector('[data-kira-model]')).toBeNull()
    rerender(<TeamAuthor t={t} provenance={{ provider: 'openai', model: 'gpt-6-luna' }} />)
    expect(screen.getByLabelText(/openai · gpt-6-luna/).getAttribute('data-engine-family')).toBe('other')
  })
})
