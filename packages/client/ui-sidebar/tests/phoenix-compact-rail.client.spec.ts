import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readNativeMenu } from '../src/client/NativeSelfMenu.ts'

const css = readFileSync(fileURLToPath(new URL('../src/client/SidebarRoot.module.css', import.meta.url)), 'utf8')
const component = readFileSync(fileURLToPath(new URL('../src/client/SidebarRoot.tsx', import.meta.url)), 'utf8')
const finalRail = css.slice(css.indexOf('/* Compact Phoenix icon rail'))

describe('Phoenix compact copper rail', () => {
  it('keeps every real navigation action and accessible toggle', () => {
    const menu = readNativeMenu({ getItem: () => null, setItem: () => {} })
    expect(menu.entries.map(entry => entry.target)).toEqual(['home', 'tasks', 'connectors', 'team', 'library'])
    expect(component).toContain('nativeMenu.entries.map')
    expect(component).toContain('aria-label={title}')
    expect(component).toContain('navigateNative(entry.target)')
    expect(component).toMatch(/width=\{wide\s*\?\s*19\s*:\s*18\}/u)
    expect(component).toMatch(/height=\{wide\s*\?\s*19\s*:\s*18\}/u)
    expect(component).toMatch(/size=\{wide\s*\?\s*19\s*:\s*18\}/u)
    expect(component).toContain('<IconNewChatOutline16 size={wide ? 14 : 18} />')
    expect(component).toContain('toggleSidebar()')
    expect(component).toContain("renderSlot('sidebar.workspaces'")
    expect(component).toContain("renderSlot('sidebar.footer.action'")
    expect(component).toContain("renderSlot('sidebar.settings'")
  })

  it('uses one authoritative compact scale with centered controls', () => {
    expect(finalRail).toContain('.root.collapsed {')
    expect(finalRail).toContain('padding: 8px 6px 10px;')
    expect(finalRail).toContain('width: calc(100% - 10px);')
    expect(finalRail).toContain('align-self: center;')
    expect(finalRail).toContain('width: 46px;')
    expect(finalRail).toContain('height: 46px;')
    expect(finalRail).toContain('.collapsed .navLink svg {\n  width: 18px;\n  height: 18px;')
    expect(finalRail).not.toContain('width: 52px;')
    expect(finalRail).not.toContain('width: 54px;')
    expect(finalRail).not.toContain('height: 54px;')
    expect(finalRail).not.toContain('width: 21px;')
    expect(finalRail).not.toContain('width: 24px;')
  })

  it('preserves the official copper emblem colors in collapsed and expanded rails', () => {
    expect(component).toContain("renderSlot('sidebar.brand.mark', { size: 34 }")
    expect(finalRail).toContain('width: 34px;')
    expect(finalRail).toContain('height: 34px;')
    const markRules = [...css.matchAll(/(?:\.brandMark|\.railMark)[^{]*\{([^}]+)\}/gu)]
    expect(markRules.length).toBeGreaterThanOrEqual(4)
    for (const rule of markRules) {
      expect(rule[1]).not.toMatch(/(?:sepia|saturate|hue-rotate|brightness|contrast|grayscale|invert|opacity)\s*\(/u)
    }
    expect(finalRail).toContain('filter: drop-shadow(0 2px 2px rgba(54, 46, 40, .10));')
    expect(finalRail).toContain('filter: drop-shadow(0 2px 3px rgba(54, 46, 40, .10));')
    expect(finalRail).toContain('.root:not(.collapsed) .brandMark img')
  })

  it('preserves legibility in low-height Chrome windows and reduced motion', () => {
    expect(finalRail).toContain('@media (max-height: 750px)')
    expect(finalRail).toContain('.collapsed .navLink { height: 42px; min-height: 42px; }')
    expect(finalRail).toContain('.collapsed .newSession { height: 43px; margin-bottom: 6px; }')
    expect(finalRail).toContain('@media (prefers-reduced-motion: reduce)')
    expect(finalRail).toContain('.collapsed .settingsArea :global(button svg)')
  })
})
