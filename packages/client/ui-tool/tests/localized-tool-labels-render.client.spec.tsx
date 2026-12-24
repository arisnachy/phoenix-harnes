// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { RunningToolCall } from '@phoenix-ai/dsh-client-runtime/client'
import type { TranslateNS } from '@phoenix-ai/dsh-client-ui-slots'
import { es, en, zh } from '../../ui-conversation/src/client/locales.ts'
import { GenericToolCard } from '../src/client/tool/toolviews/GenericToolCard.tsx'

const lookup = (dictionary: Record<string, string>) => ((key: string) => dictionary[key] ?? key) as TranslateNS<'conversation'>
const description = 'Find accept and video.mp4 handling in receipts'
const command = 'Get-ChildItem -LiteralPath "C:\\Videos\\video.mp4"'
const block: RunningToolCall = {
  callId: 'locale-ui', name: 'pwsh', argsRaw: JSON.stringify({ command, description }),
  turn: 1, step: 1, time: 1, callView: null, subCalls: [],
}
afterEach(cleanup)

describe('actual shell row localization', () => {
  it('renders the neutral Spanish heading and keeps original prose in expanded diagnostic detail', () => {
    const view = render(<GenericToolCard t={lookup(es)} toolName="pwsh" callId={block.callId} block={block} openFile={() => {}} />)
    expect(view.getByText('PowerShell')).toBeTruthy()
    expect(view.getByText('Actividad de terminal')).toBeTruthy()
    expect(view.queryByText(description)).toBeNull()
    fireEvent.click(view.getByText('Actividad de terminal'))
    expect(view.getByText('Descripción original: ' + description)).toBeTruthy()
    expect(view.getByText(/Get-ChildItem/)).toBeTruthy()
    expect(JSON.parse(block.argsRaw).command).toBe(command)
  })
  it('normalizes the actual terminal presenter description and preserves it in expanded detail', () => {
    const actual = { ...block, callView: { card: 'terminal' as const, title: command, description } }
    const view = render(<GenericToolCard t={lookup(es)} toolName="pwsh" callId={actual.callId} block={actual} openFile={() => {}} />)
    expect(view.getByText('Actividad de terminal')).toBeTruthy()
    fireEvent.click(view.getByText('Actividad de terminal'))
    expect(view.getByText('Descripción original: ' + description)).toBeTruthy()
    expect(view.getByText(command, { exact: false })).toBeTruthy()
  })
  it('keeps English when requested and uses Chinese chrome for a Chinese locale', () => {
    const view = render(<GenericToolCard t={lookup(en)} toolName="pwsh" callId={block.callId} block={block} openFile={() => {}} />)
    expect(view.getByText(description)).toBeTruthy()
    view.rerender(<GenericToolCard t={lookup(zh)} toolName="pwsh" callId={block.callId} block={block} openFile={() => {}} />)
    expect(view.getByText('终端操作')).toBeTruthy()
  })
})
