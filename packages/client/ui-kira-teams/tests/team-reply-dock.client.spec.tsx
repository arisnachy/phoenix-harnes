// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TeamReplyDock, type TeamReplyChoice } from '../src/client/TeamReplyDock.tsx'

afterEach(cleanup)
const View = TeamReplyDock as unknown as ComponentType<Record<string, unknown>>
const choice: TeamReplyChoice = {
  messageId: 'message-1',
  authorId: 'kira',
  name: 'Kira',
  preview: 'Primero revisamos la cola.',
}

function composerWithReply(selected: TeamReplyChoice | undefined, clearReply: () => void) {
  return <>
    <View
      useReplyChoice={(select: (value: TeamReplyChoice | undefined) => unknown) => select(selected)}
      clearReply={clearReply}
      t={(key: string, values?: { name: string }) =>
        key === 'chat.replyingTo' ? `Respondiendo a ${values?.name}` : 'Cancelar respuesta'}
    />
    <textarea aria-label="Mensaje" defaultValue="Borrador sin enviar" />
  </>
}

it('shows the selected reply above the existing composer and dismisses it without losing the draft', () => {
  let selected: TeamReplyChoice | undefined = choice
  const clearReply = vi.fn(() => { selected = undefined })
  const { container, rerender } = render(composerWithReply(selected, clearReply))
  const composer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Mensaje' })
  const reply = container.querySelector('[data-team-reply-context]')
  expect(reply?.nextElementSibling).toBe(composer)
  expect(screen.getByText('Respondiendo a Kira')).toBeTruthy()
  expect(screen.getByText(choice.preview).tagName).toBe('BLOCKQUOTE')
  expect(screen.getAllByRole('textbox')).toEqual([composer])

  const cancel = screen.getByRole('button', { name: 'Cancelar respuesta' })
  expect(cancel.getAttribute('type')).toBe('button')
  fireEvent.click(cancel)
  expect(clearReply).toHaveBeenCalledOnce()
  rerender(composerWithReply(selected, clearReply))

  expect(container.querySelector('[data-team-reply-context]')).toBeNull()
  expect(screen.queryByText(choice.preview)).toBeNull()
  expect(composer.value).toBe('Borrador sin enviar')
})
