// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ModelActivityAvatar, portraitSrcForKind } from '../src/client/ModelActivityAvatar.tsx'

afterEach(cleanup)

const packageRoot = join(process.cwd(), 'packages/client/ui-kira-teams')
const dockCss = readFileSync(join(packageRoot, 'src/client/KiraTeamsDock.module.css'), 'utf8')
const companionCss = readFileSync(join(packageRoot, '../ui-conversation/src/client/skeleton/CompanionDock.module.css'), 'utf8')
const avatarCss = readFileSync(join(packageRoot, 'src/client/ModelActivityAvatar.module.css'), 'utf8')
const teamChatCss = readFileSync(join(packageRoot, 'src/client/TeamChatMessage.module.css'), 'utf8')
const frameCss = readFileSync(join(packageRoot, '../ui-layout/src/client/AppFrame.module.css'), 'utf8')
const conversationCss = readFileSync(
  join(packageRoot, '../ui-conversation/src/client/skeleton/ConversationRoot.module.css'),
  'utf8',
)
const chatCss = readFileSync(
  join(packageRoot, '../ui-conversation/src/client/chat/ChatView.module.css'),
  'utf8',
)

describe('KIRA mission-control layout regression', () => {
  it('keeps the narrow Kira rail within the shared responsive activity seat', () => {
    expect(dockCss).toMatch(/\.root\s*{[^}]*min-width:\s*0;[^}]*width:\s*100%/s)
    expect(dockCss).not.toMatch(/\.root\s*{[^}]*position:\s*(?:fixed|absolute)/s)
    expect(dockCss).not.toMatch(/\.strip\s*{/s)
    expect(dockCss).not.toMatch(/\.detailsPanel\s*{/s)
    expect(dockCss).not.toMatch(/\.focusActivity\s*{/s)
    expect(dockCss).toMatch(/\.rail\s*{[^}]*width:\s*100%/s)
    expect(dockCss).toMatch(/\.railAgents\s*{[^}]*overflow-y:\s*auto/s)
    expect(dockCss).not.toMatch(/grid-template-columns:\s*repeat\(2,/s)
    expect(avatarCss).toMatch(/\.avatar\s*{[^}]*width:\s*42px;[^}]*height:\s*42px/s)
    expect(companionCss).toMatch(/\.dock\s*{[^}]*position:\s*relative;[^}]*flex:\s*0 0 58px/s)
    // Narrow rules appear in separate container blocks. Inspect each complete
    // block without importing the unrelated desktop-only positioning rules.
    const narrow = [...companionCss.matchAll(/@container finix-workspace \(max-width: 849px\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gs)]
      .map(match => match[1]).join('\n')
    expect(narrow).toMatch(/\.dock\s*{[^}]*order:\s*-1/s)
    expect(narrow).not.toMatch(/position:\s*(?:fixed|absolute)/)
  })

  it('keeps the chat and composer centered, including legacy overlay integrations', () => {
    expect(frameCss).not.toMatch(/--dsh-kira-chat-clearance/)
    expect(frameCss).not.toMatch(/--dsh-kira-chat-content-width/)
    expect(frameCss).not.toMatch(/--dsh-kira-composer-max-width/)
    expect(conversationCss).not.toMatch(/padding-right:\s*var\(--dsh-kira-chat-clearance/)
    expect(conversationCss).toMatch(/--dsh-chat-content-width:\s*768px/)
    expect(conversationCss).toMatch(/--dsh-composer-card-max-width:\s*calc\(var\(--dsh-chat-content-width\) \+ 32px\)/)
    expect(frameCss).toMatch(/--dsh-chat-floating-overlay-axis-shift:\s*var\(--dsh-overlay-stable-chat-axis-offset, 0px\)/)
    // Compatibility registrations in shell.workspace must float as well.
    expect(frameCss).toMatch(/data-kira-teams[^}]+> \[data-shell-workspace\]\s*{[^}]*position:\s*absolute/s)
    expect(conversationCss).toMatch(
      /\.composerSeat\s*{[^}]*translateX\(calc\(0px - var\(--dsh-chat-floating-overlay-axis-shift, 0px\)\)\)/s,
    )
    expect(chatCss).toMatch(/\.column\s*{[^}]*translateX\(calc\(0px - var\(--dsh-chat-floating-overlay-axis-shift, 0px\)\)\)/s)
    expect(teamChatCss).toMatch(/\.row\s*{[^}]*width:\s*100%/s)
    expect(teamChatCss).not.toMatch(/\.row\s*{[^}]*position:\s*(?:fixed|absolute)/s)
    expect(teamChatCss).not.toMatch(/width:\s*(?:100vw|calc\(100vw)/s)
  })

  it('renders each persona from bundled portrait pixels while keeping phase data for animation', () => {
    const { container } = render(<ModelActivityAvatar
      kind="cobalto"
      activity={{ model: 'gpt-5.6-luna', phase: 'verifying' }}
      running
      pending={false}
    />)
    const avatar = container.querySelector<HTMLElement>('[data-avatar="cobalto"]')
    const portrait = avatar?.querySelector('img[data-agent-portrait-image]')
    expect(portrait?.getAttribute('src')).toBe(portraitSrcForKind('cobalto'))
    expect(portrait?.getAttribute('src')).toMatch(/^data:image\/webp;base64,/)
    expect(avatar?.dataset.phase).toBe('verifying')
    expect(avatar?.dataset.state).toBe('running')
  })
})
