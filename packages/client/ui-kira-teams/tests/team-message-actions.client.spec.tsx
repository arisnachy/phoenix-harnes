// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AssistantReactionAction, TeamMessageActions } from '../src/client/TeamMessageActions.tsx'
import type { TeamChatReaction } from '@phoenix-ai/dsh-agent-team/chat-types'
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
const View = TeamMessageActions as unknown as ComponentType<Record<string, unknown>>
const AssistantView = AssistantReactionAction as unknown as ComponentType<Record<string, unknown>>
it('groups actual participants and removes only the user reaction from the selected message', async () => {
  const reactions: TeamChatReaction[] = ['user', 'kira', 'agent'].map((kind, index) => ({
    id: String(index), messageId: 'finding', reactorId: kind, reactorName: kind === 'agent' ? 'Zenith' : kind === 'kira' ? 'Kira' : 'User',
    reactorKind: kind as TeamChatReaction['reactorKind'], emoji: '👩🏽‍💻', createdAt: index,
  }))
  const react = vi.fn(async () => {})
  render(<View messageId="finding" authorId="agent" authorKind="agent" authorName="Zenith" replyPreview="Finding"
    useProjection={(key: string) => key === 'teamChatReactions' ? { finding: reactions } : { agent: { id: 'agent', name: 'Zenith', avatar: 'zenith' } }}
    react={react} reply={vi.fn()} t={(key: string) => key} />)
  const chip = screen.getByRole('button', { name: '👩🏽‍💻 · User, Kira, Zenith' })
  expect(chip.getAttribute('title')).toBe('User, Kira, Zenith')
  expect(chip.getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(chip)
  await vi.waitFor(() => { expect(react).toHaveBeenCalledWith('finding', '👩🏽‍💻', false) })
})
it('uses the same message identity for a quoted reply and Unicode quick reactions', async () => {
  const reply = vi.fn()
  const react = vi.fn(async () => {})
  render(<View messageId="finding" authorId="worker" authorKind="agent" authorName="Zenith" replyPreview="Verified evidence"
    useProjection={() => undefined} react={react} reply={reply} t={(key: string) => key} />)
  fireEvent.click(screen.getByRole('button', { name: 'chat.reply' }))
  expect(reply).toHaveBeenCalledWith('finding', 'worker', 'Zenith', 'Verified evidence')
  const addReaction = screen.getByRole('button', { name: 'chat.addReaction' })
  expect(addReaction.textContent).toBe('')
  expect(addReaction.querySelector('svg')).not.toBeNull()
  fireEvent.click(addReaction)
  fireEvent.click(screen.getByRole('button', { name: '❤️' }))
  await vi.waitFor(() => { expect(react).toHaveBeenCalledWith('finding', '❤️', true) })
})

it('moves ordinary Kira reaction affordance into the assistant footer toolbar only', () => {
  const react = vi.fn(async () => {})
  const ordinary = render(<View sessionId="root" messageId="kira-answer" authorId="kira" authorKind="kira"
    useProjection={() => undefined} react={react} t={(key: string) => key} />)
  expect(ordinary.queryByRole('button', { name: 'chat.addReaction' })).toBeNull()
  ordinary.unmount()

  const footer = render(<AssistantView sessionId="root" messageId="kira-answer"
    useProjection={() => undefined} react={react} t={(key: string) => key} />)
  expect(footer.getByRole('button', { name: 'chat.addReaction' })).toBeTruthy()
  expect(footer.container.querySelector('[data-reaction-placement="assistant-toolbar"]')).toBeTruthy()
})


it('keeps inherited team messages readable without exposing actions for another mission', () => {
  const react = vi.fn()
  const reply = vi.fn()
  render(<View sessionId="fork-root" originMissionId="original-root" messageId="team-member:original-child"
    authorId="original-root" authorKind="kira" useProjection={() => undefined} react={react} reply={reply} t={(key: string) => key} />)
  const action = screen.getByRole('button', { name: 'chat.addReaction' })
  expect(action.hasAttribute('disabled')).toBe(true)
  fireEvent.click(action)
  expect(react).not.toHaveBeenCalled()
})

it('pulses a fresh reaction even when it lands with the first projection frame', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
  const animate = vi.fn(() => ({ playState: 'running' }))
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate })
  try {
    const fresh: TeamChatReaction = {
      id: 'fresh-argo', messageId: 'fresh-message', reactorId: 'argo', reactorName: 'Argo',
      reactorKind: 'agent', emoji: '🔥', createdAt: Date.now(),
    }
    render(<View messageId="fresh-message" authorId="user" authorKind="user"
      useProjection={(key: string) => key === 'teamChatReactions' ? { 'fresh-message': [fresh] } : {}}
      react={vi.fn()} reply={vi.fn()} t={(key: string) => key} />)
    expect(animate).toHaveBeenCalled()
  } finally {
    if (originalAnimate === undefined) delete (HTMLElement.prototype as { animate?: unknown }).animate
    else Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate)
  }
})

it('pulses only a newly received real reaction and respects reduced motion', () => {
  const first: TeamChatReaction = { id: 'kira-like', messageId: 'human-message', reactorId: 'kira', reactorName: 'Kira',
    reactorKind: 'kira', emoji: '👍', createdAt: 1 }
  const incoming: TeamChatReaction = { ...first, id: 'argo-like', reactorId: 'argo', reactorName: 'Argo', reactorKind: 'agent' }
  const projection = (reactions: TeamChatReaction[]) => (key: string) => key === 'teamChatReactions' ? { 'human-message': reactions } : {}
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const props = { messageId: 'human-message', authorId: 'user', authorKind: 'user', react: vi.fn(), reply: vi.fn(), t: (key: string) => key }
  const view = render(<View {...props} useProjection={projection([first])} />)
  const button = screen.getByRole('button', { name: '👍 · Kira' })
  const animate = vi.fn()
  button.animate = animate
  view.rerender(<View {...props} useProjection={projection([first])} />)
  expect(animate).not.toHaveBeenCalled()
  view.rerender(<View {...props} useProjection={projection([first, incoming])} />)
  expect(animate).toHaveBeenCalledTimes(1)
  view.rerender(<View {...props} useProjection={projection([first, incoming])} />)
  expect(animate).toHaveBeenCalledTimes(1)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  view.rerender(<View {...props} useProjection={projection([first, incoming, { ...incoming, id: 'another-real-reaction' }])} />)
  expect(animate).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
})

it('shows reaction errors, allows another attempt, and quotes missing optional metadata as empty', async () => {
  const reply = vi.fn()
  const react = vi.fn()
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockRejectedValueOnce('offline')
    .mockResolvedValueOnce(undefined)
  render(<View messageId="reply-target" authorId="worker" authorKind="agent"
    useProjection={() => undefined} react={react} reply={reply} t={(key: string) => key} />)
  fireEvent.click(screen.getByRole('button', { name: 'chat.reply' }))
  expect(reply).toHaveBeenCalledWith('reply-target', 'worker', '', '')
  fireEvent.click(screen.getByRole('button', { name: 'chat.addReaction' }))
  fireEvent.click(screen.getByRole('button', { name: '❤️' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Unavailable')
  fireEvent.click(screen.getByRole('button', { name: '❤️' }))
  await vi.waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Error') })
  fireEvent.click(screen.getByRole('button', { name: '❤️' }))
  await vi.waitFor(() => {
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'chat.addReaction' }).getAttribute('aria-expanded')).toBe('false')
  })
  expect(react.mock.calls).toEqual(Array.from({ length: 3 }, () => ['reply-target', '❤️', true]))
})

it('uses the full native picker for an emoji outside quick reactions without sending another while pending', async () => {
  vi.stubGlobal('IntersectionObserver', class {
    private readonly targets = new Set<Element>()
    constructor(private readonly callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) {
      this.targets.add(target)
      queueMicrotask(() => {
        if (this.targets.has(target)) this.callback([{ target, isIntersecting: true, intersectionRatio: 1 }])
      })
    }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  })
  const pending = Promise.withResolvers<undefined>()
  const react = vi.fn(() => pending.promise)
  render(<View messageId="native-target" authorId="user" authorKind="user"
    useProjection={() => undefined} react={react} t={(key: string) => key} />)
  const add = screen.getByRole('button', { name: 'chat.addReaction' })
  fireEvent.click(add)
  fireEvent.click(screen.getByRole('button', { name: '+' }))
  const search = await screen.findByPlaceholderText('chat.searchEmoji')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fireEvent.change(search, { target: { value: 'grinning face' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  const emoji = document.querySelector<HTMLButtonElement>('button[data-unified="1f600"]')
  expect(emoji?.getAttribute('aria-label')).toBeTruthy()
  expect(emoji?.textContent).toBe('😀')
  fireEvent.click(emoji!)
  expect(react).toHaveBeenCalledExactlyOnceWith('native-target', '😀', true)
  fireEvent.click(emoji!)
  expect(react).toHaveBeenCalledTimes(1)
  // The picker debounces its suggested-emoji state even after selection.
  await act(async () => { await vi.advanceTimersByTimeAsync(250) })
  await act(async () => { pending.resolve(undefined) })
  expect(add.getAttribute('aria-expanded')).toBe('false')

})

it('keeps fresh projected reactions safe without Web Animations or an inline Kira chip', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const entry: TeamChatReaction = {
    id: 'fresh-user', messageId: 'recent', reactorId: 'user', reactorName: 'User',
    reactorKind: 'user', emoji: '👍', createdAt: Date.now(),
  }
  const props = {
    messageId: 'recent',
    useProjection: (key: string) => key === 'teamChatReactions' ? { recent: [entry] } : {},
    react: vi.fn(), t: (key: string) => key,
  }
  const inline = render(<View {...props} authorKind="kira" />)
  expect(inline.queryByRole('button', { name: '👍 · User' })).toBeNull()
  inline.unmount()
  const withChip = render(<View {...props} authorKind="user" />)
  expect(withChip.getByRole('button', { name: '👍 · User' }).getAttribute('aria-pressed')).toBe('true')
})
