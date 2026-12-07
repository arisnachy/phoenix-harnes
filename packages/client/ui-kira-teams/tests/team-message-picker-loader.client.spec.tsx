// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TeamMessageActions } from '../src/client/TeamMessageActions.tsx'

// The plugin loader nests the CommonJS default under its ESM namespace.
// Exercise that boundary separately from the actual installed picker test.
vi.mock('emoji-picker-react', () => ({
  EmojiStyle: { NATIVE: 'native' },
  default: { default: ({ emojiStyle, searchPlaceHolder, onEmojiClick }: {
    emojiStyle: string
    searchPlaceHolder: string
    onEmojiClick: (value: { emoji: string }) => void
  }) => <button type="button" data-emoji-style={emojiStyle}
    onClick={() => { onEmojiClick({ emoji: '🧪' }) }}>{searchPlaceHolder}</button> },
}))

afterEach(cleanup)
const View = TeamMessageActions as unknown as ComponentType<Record<string, unknown>>

it('unwraps the picker exported through the plugin loader and sends its native selection', async () => {
  const react = vi.fn(async () => {})
  render(<View messageId="wrapped-picker" authorKind="user"
    useProjection={() => undefined} react={react} t={(key: string) => key} />)
  fireEvent.click(screen.getByRole('button', { name: 'chat.addReaction' }))
  fireEvent.click(screen.getByRole('button', { name: '+' }))
  const picker = await screen.findByRole('button', { name: 'chat.searchEmoji' })
  expect(picker.getAttribute('data-emoji-style')).toBe('native')
  fireEvent.click(picker)
  await vi.waitFor(() => {
    expect(react).toHaveBeenCalledExactlyOnceWith('wrapped-picker', '🧪', true)
    expect(screen.getByRole('button', { name: 'chat.addReaction' }).getAttribute('aria-expanded')).toBe('false')
  })
})
