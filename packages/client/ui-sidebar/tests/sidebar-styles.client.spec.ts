/** Sidebar shell style contracts shared with its slot-owned controls. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/SidebarRoot.module.css', import.meta.url)), 'utf8')

/**
 * Declarations of one exact selector, keyed by property.
 * @param selector - exact selector text.
 * @returns the normalized declarations, or undefined when absent.
 */
function declarations(selector: string): Map<string, string> | undefined {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  for (const [, selectorList = '', body = ''] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectorList.split(',').map(value => value.trim()).includes(selector)) continue
    const found = new Map<string, string>()
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      found.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim().replace(/\s+/g, ' '))
    }
    return found
  }
  return undefined
}

describe('SidebarRoot.module.css', () => {
  it('shares and cancels the wide shell trailing padding structurally', () => {
    const root = declarations('.root')
    expect(root?.get('--dsh-sidebar-inline-padding')).toBe('10px')
    expect(root?.get('padding')).toBe('6px var(--dsh-sidebar-inline-padding)')
    expect(declarations('.regionArea')?.get('margin-left')).toBe('-4px')
    expect(declarations('.regionArea')?.get('padding-left')).toBe('4px')
    expect(declarations('.regionArea')?.get('margin-right')).toBe(
      'calc(-1 * var(--dsh-sidebar-inline-padding))',
    )
    expect(declarations('.collapsed .regionArea')?.get('margin-left')).toBe('0')
    expect(declarations('.collapsed .regionArea')?.get('padding-left')).toBe('0')
    expect(declarations('.collapsed .regionArea')?.get('margin-right')).toBe('0')
  })

  it('moves the four upper controls while the settings seat only fades', () => {
    const animation = 'rail-in 80ms ease-out'
    for (const selector of [
      '.railIn .iconButton',
      '.railIn .newSession',
      '.railIn .regionArea',
    ]) {
      expect(declarations(selector)?.get('animation')).toBe(animation)
    }
    expect(declarations('.railIn .footArea')?.get('animation')).toBe(
      'rail-fade-in 80ms ease-out',
    )
    expect(css).toMatch(
      /@keyframes rail-in\s*\{\s*from\s*\{\s*opacity: \.55;\s*}\s*}/,
    )
    expect(css).toMatch(/@keyframes rail-fade-in\s*\{\s*from\s*\{\s*opacity: 0;\s*}\s*}/)
  })

  it('exports shared rail dimensions and centers navigation controls', () => {
    expect(css).toContain('--dsh-sidebar-rail-control-width: 46px')
    expect(css).toContain('--dsh-sidebar-rail-control-height: 46px')
    expect(css).toContain('--dsh-sidebar-rail-control-height: 42px')
    expect(declarations('.collapsed .primaryNavigation')?.get('align-self')).toBe('center')
    expect(declarations('.collapsed .primaryNavigation')?.get('width')).toBe('var(--dsh-sidebar-rail-control-width)')
    expect(declarations('.collapsed .navLink')?.get('width')).toBe('var(--dsh-sidebar-rail-control-width)')
    expect(declarations('.collapsed .navLink')?.get('height')).toBe('var(--dsh-sidebar-rail-control-height)')
    expect(declarations('.collapsed .navLink')?.get('place-items')).toBe('center')
  })

  it('keeps a calmer PHOENIX identity inside the existing header geometry', () => {
    expect(declarations('.logoRow')?.get('height')).toBe('56px')
    expect(declarations('.logoRow')?.get('margin-bottom')).toBe('4px')
    expect(declarations('.brandIdentity')?.get('height')).toBe('36px')
    expect(declarations('.brandMark img')?.get('width')).toBe('38px')
    expect(declarations('.brandMark img')?.get('height')).toBe('38px')
    expect(declarations('.brandName')?.get('height')).toBe('30px')
    expect(declarations('.brandName')?.get('line-height')).toBe('1')
    expect(declarations('.brandName')?.get('font-size')).toBe('17px')
    expect(declarations('.brandName')?.get('font-weight')).toBe('600')
    expect(declarations('.brandName')?.get('letter-spacing')).toBe('0.18em')
    expect(declarations('.brandName')?.get('border-left')).toBe('none')
    expect(declarations('.fallbackBrandName')?.get('font-size')).toBe('0')
    expect(declarations('.fallbackBrandName')?.get('white-space')).toBe('nowrap')
  })

  it('renders New Session as a compact left-aligned sidebar row', () => {
    const row = declarations('.newSession')
    expect(row?.get('justify-content')).toBe('flex-start')
    expect(row?.get('width')).toBe('100%')
    expect(row?.get('height')).toBe('36px')
    expect(row?.get('padding')).toBe('0 10px')
    expect(row?.get('margin')).toBe('0 0 6px')
    expect(row?.get('border')).toBe('1px solid transparent')
    expect(row?.get('border-radius')).toBe('8px')
    expect(row?.get('background')).toBe('transparent')
    expect(row?.get('font-weight')).toBe('400')
    expect(declarations('.newSession:hover')?.get('background')).toBe(
      'var(--dsw-alias-interactive-bg-hover)',
    )
    expect(declarations('.newSession:focus-visible')?.get('background')).toBe(
      'var(--dsw-alias-interactive-bg-hover)',
    )
    expect(declarations('.newSession:focus-visible')?.get('outline')).toBe(
      '2px solid var(--dsw-alias-state-business-primary)',
    )
  })
})
