import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/chat/MessageItem.module.css', import.meta.url), 'utf8')

describe('chat author portrait sizing', () => {
  it('uses a larger portrait and reserves matching space beside the message', () => {
    expect(css).toMatch(/\.userRow\s*\{[^}]*--user-avatar-size:\s*56px;[^}]*padding-right:\s*calc\(var\(--user-avatar-size\) \+ 10px\)/u)
    expect(css).toMatch(/\.userAvatar\s*\{[^}]*width:\s*var\(--user-avatar-size\);[^}]*height:\s*var\(--user-avatar-size\);/u)
    expect(css).toMatch(/@media\s*\(max-width:\s*520px\)\s*\{\s*\.userRow\s*\{\s*--user-avatar-size:\s*46px/u)
  })
})
