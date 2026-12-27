import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyPhoenixVisualBaseline } from './phoenix-visual-baseline.mjs'

const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'phoenix-visual-guard-'))
  roots.push(root)
  const files = {
    'packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css':
      '.unifiedHeader { min-height: 72px; max-width: 1200px; } @container conversation-root (max-width: 700px) {} .unifiedHeader .sessionNavRow {} .unifiedHeader .crumbCurrent { text-overflow: ellipsis; }',
    'packages/client/ui-sidebar/src/client/SidebarRoot.module.css':
      '.root.collapsed {} .collapsed .primaryNavigation {} .collapsed .navLink {} --phoenix-side-ember: var(--dsw-specific-phoenix-nav-action);',
    'packages/client/ui-layout/src/client/columns.ts':
      'export const SIDEBAR_COLLAPSED = 72',
    'packages/client/ui-conversation/src/client/chat/ChatView.module.css':
      '.turnStatusBrand { color: #ea5b22; } .phoenixActivity::before {}',
    'packages/client/ui-theme/src/theme-settings.ts':
      "export const DEFAULT_PREFERENCE: ThemePreference = 'light'",
    'packages/client/ui-theme/src/client/styles.ts':
      "installThemeStyles const leases = new Map lease.owners += 1 import designPlatform from '../styles/design-platform.css?inline' ['design-platform.css', designPlatform]",
    'packages/client/ui-theme/src/styles/design-platform.css':
      '--dsw-static-phoenix-orange-500: rgb(180, 91, 57); --dsw-alias-bg-base: rgb(248, 247, 244); --dsw-alias-label-primary-bluish: var(--dsw-static-phoenix-orange-600); --dsw-specific-phoenix-accent: var(--dsw-static-phoenix-orange-500);',
    'apps/web/index.html':
      '<html><head><meta name="phoenix-ui" content="modern-orange" /></head></html>',
    'packages/client/ui-theme/src/styles/base.css': ':root { color-scheme: light; }',
    'packages/client/ui-sidebar/lib/client.js': 'const css = "--phoenix-side-ember:#e76020;--phoenix-side-outline:orange";',
    'packages/client/ui-conversation/lib/client.js': 'const css = "--dsh-chat-content-width:768px"; const classes = { unifiedHeader: "hashed" };',
    'packages/client/ui-theme/lib/client.js': 'const css = "--dsw-font-family:Arial;--ds-ease-in-out:ease";',
    'apps/web/dist/index.html': '<!doctype html><html><head><title>PHOENIX</title></head><body><main>Valid compiled Phoenix frontend entry</main></body></html>',
  }
  for (const [relative, body] of Object.entries(files)) {
    const path = join(root, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
  }
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('PHOENIX visual release integrity', () => {
  it('accepts the approved compact shell and global stylesheet contract', () => {
    expect(verifyPhoenixVisualBaseline(fixture())).toBe(true)
  })
  it('rejects a release missing the warm sidebar theme before activation', () => {
    const root = fixture()
    const path = join(root, 'packages/client/ui-sidebar/src/client/SidebarRoot.module.css')
    writeFileSync(path, readFileSync(path, 'utf8').replace('--phoenix-side-ember: var(--dsw-specific-phoenix-nav-action)', ''))
    expect(() => verifyPhoenixVisualBaseline(root)).toThrow('missing --phoenix-side-ember:')
  })
  it('rejects a legacy blue-and-white palette even when the default is still light', () => {
    const root = fixture()
    const path = join(root, 'packages/client/ui-theme/src/styles/design-platform.css')
    writeFileSync(path, readFileSync(path, 'utf8').replace('rgb(180, 91, 57)', 'rgb(37, 99, 235)'))
    expect(() => verifyPhoenixVisualBaseline(root)).toThrow('missing --dsw-static-phoenix-orange-500:')
  })
  it('rejects the old HTML entry without a Phoenix modern-theme marker', () => {
    const root = fixture()
    const path = join(root, 'apps/web/index.html')
    writeFileSync(path, '<html><head></head></html>')
    expect(() => verifyPhoenixVisualBaseline(root)).toThrow('modern-orange')
  })
  it('rejects a client bundle with an outdated sidebar even when source CSS is current', () => {
    const root = fixture()
    const path = join(root, 'packages/client/ui-sidebar/lib/client.js')
    writeFileSync(path, 'const css = "old neutral sidebar";')
    expect(() => verifyPhoenixVisualBaseline(root)).toThrow('missing compiled style --phoenix-side-ember')
  })
  it('rejects an incomplete conversation bundle instead of replacing the approved top bar', () => {
    const root = fixture()
    const path = join(root, 'packages/client/ui-conversation/lib/client.js')
    writeFileSync(path, 'const css = "--dsh-chat-content-width:768px";')
    expect(() => verifyPhoenixVisualBaseline(root)).toThrow('missing compiled style unifiedHeader')
  })
  it('rejects a client build without its theme module even if the web entry exists', () => {
    const root = fixture()
    rmSync(join(root, 'packages/client/ui-theme/lib/client.js'))
    expect(() => verifyPhoenixVisualBaseline(root)).toThrow('missing compiled browser theme')
  })
  it('rejects an incomplete web build rather than promoting a white fallback UI', () => {
    const root = fixture()
    writeFileSync(join(root, 'apps/web/dist/index.html'), '')
    expect(() => verifyPhoenixVisualBaseline(root)).toThrow('missing built web entry')
  })
})
