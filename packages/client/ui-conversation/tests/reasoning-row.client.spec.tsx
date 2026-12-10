// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@phoenix-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@phoenix-ai/dsh-client-locale/src/locales/zh.ts'
import { AssistantMarkdown, type AssistantMarkdownProps } from '../src/client/chat/AssistantMarkdown.tsx'
import { en, es, zh } from '../src/client/locales.ts'
import { ReasoningRow } from '../src/client/chat/ReasoningRow.tsx'

let nextAnimationFrameId = 1
let animationFrames = new Map<number, FrameRequestCallback>()

function flushAnimationFrames(count: number): void {
  for (let index = 0; index < count; index += 1) {
    const callbacks = [...animationFrames.values()]
    animationFrames.clear()
    for (const callback of callbacks) callback(index)
  }
}

beforeEach(() => {
  nextAnimationFrameId = 1
  animationFrames = new Map()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextAnimationFrameId
    nextAnimationFrameId += 1
    animationFrames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    animationFrames.delete(id)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = makeTranslate(zh, commonZh)
const renderMessageImages: AssistantMarkdownProps['renderMessageImages'] = () => null

describe('ReasoningRow', () => {
  it('auto-opens while streaming, keeps a manual collapse, and auto-collapses on settle', () => {
    const view = render(
      <ReasoningRow t={t} text={'Inspect the session\nNewest reasoning tokens'} running />,
    )
    const row = view.getByRole('button')
    // Streaming phase starts expanded but exposes only a localized status.
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.container.querySelector('[class*="thinkBody"]')?.textContent).toContain(zh['reasoning.running'])
    expect(view.container.textContent).not.toContain('Newest reasoning tokens')

    // A manual collapse wins for the rest of the phase.
    fireEvent.click(view.getByText(zh['reasoning.title']))
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(view.getByText(zh['reasoning.running'])).toBeTruthy()

    view.rerender(
      <ReasoningRow t={t} text={'Inspect the session\nNewest reasoning tokens keep arriving'} running />,
    )

    // Settling auto-collapses and keeps the localized status.
    view.rerender(
      <ReasoningRow t={t} text={'Inspect the session\nNewest reasoning tokens keep arriving\n'} running={false} />,
    )
    flushAnimationFrames(3)
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(view.getByText(zh['reasoning.hidden'])).toBeTruthy()
    expect(view.container.textContent).not.toContain('Newest reasoning tokens keep arriving')
    expect(view.queryByText('运行中')).toBeNull()
  })

  it.each([es, en, zh])('renders only the localized public activity summary', (locale) => {
    const translate = makeTranslate(locale, commonZh)
    const activitySummary = translate('activity.latestOne', { action: translate('activity.searching') })
    const view = render(<ReasoningRow t={translate} text={'Private marker'} running activitySummary={activitySummary} />)
    expect(view.getByText(activitySummary)).toBeTruthy()
    expect(view.container.textContent).not.toContain('Private marker')
    view.rerender(<ReasoningRow t={translate} text={'Private marker'} running={false} activitySummary={activitySummary} />)
    fireEvent.click(view.getByText(locale['reasoning.title']))
    expect(view.getByText(activitySummary)).toBeTruthy()
    expect(view.queryByText(locale['reasoning.body'])).toBeNull()
  })

  it('expands from either Think or the reasoning summary', () => {
    const view = render(
      <ReasoningRow t={t} text={'Inspect the session\nCheck persistence'} running={false} />,
    )
    const row = view.getByRole('button')

    fireEvent.click(view.getByText(zh['reasoning.hidden']))
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(zh['reasoning.body'])).toBeTruthy()

    fireEvent.click(view.getByText(zh['reasoning.title']))
    expect(row.getAttribute('aria-expanded')).toBe('false')
  })

  it('expanded Razonamiento drops the inline summary and renders localized status, no IN card', () => {
    const view = render(
      <ReasoningRow t={t} text={'Inspect the session\nCheck persistence'} running={false} />,
    )
    fireEvent.click(view.getByText(zh['reasoning.title']))
    expect(view.getAllByText(zh['reasoning.body'])).toHaveLength(1)
    expect(view.queryByText('IN')).toBeNull()
    expect(view.container.querySelector('[class*="ioCard"]')).toBeNull()
    expect(view.container.querySelector('[class*="thinkBody"]')).not.toBeNull()
  })
})

it('does not duplicate internal reasoning in the assistant prose', () => {
  const view = render(<AssistantMarkdown
    t={t}
    blocks={[
      { kind: 'reasoning', text: 'Synthetic hidden marker' },
      { kind: 'text', text: 'Visible answer.' },
    ]}
    streaming={false}
    renderMessageImages={renderMessageImages}
  />)
  expect(view.getByText('Visible answer.')).toBeTruthy()
  expect(view.queryByText('Synthetic hidden marker')).toBeNull()
  expect(view.queryByRole('button')).toBeNull()
})
