#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Product visual baseline for automatic Windows updates. A runtime that loses
 * these defining stylesheet rules must NOT be promoted merely because the
 * TypeScript build succeeded. Keep this deliberately narrow: it protects the
 * approved look, not a user's light/dark preference.
 */
export function verifyPhoenixVisualBaseline(root) {
  const required = [
    ['packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css',
      ['.unifiedHeader', 'min-height: 72px;', 'max-width: 1200px;', '@container conversation-root (max-width: 700px)', '.unifiedHeader .sessionNavRow', '.unifiedHeader .crumbCurrent', 'text-overflow: ellipsis;']],
    ['packages/client/ui-sidebar/src/client/SidebarRoot.module.css',
      ['--phoenix-side-ember: var(--dsw-specific-phoenix-nav-action);', '.root.collapsed', '.collapsed .primaryNavigation', '.collapsed .navLink']],
    ['packages/client/ui-layout/src/client/columns.ts',
      ['export const SIDEBAR_COLLAPSED = 72']],
    ['packages/client/ui-conversation/src/client/chat/ChatView.module.css',
      ['.turnStatusBrand', 'color: #ea5b22;', '.phoenixActivity::before']],
    ['packages/client/ui-theme/src/theme-settings.ts',
      ["DEFAULT_PREFERENCE: ThemePreference = 'light'"]],
    ['packages/client/ui-theme/src/client/styles.ts',
      ['installThemeStyles', 'const leases = new Map', 'lease.owners += 1']],
    ['packages/client/ui-theme/src/styles/base.css', [':root']],
    // Phoenix approved terracotta is the product default independently of the
    // user's light/dark/system choice. Reject blue/white theme regressions.
    ['packages/client/ui-theme/src/styles/design-platform.css', [
      '--dsw-static-phoenix-orange-500: rgb(180, 91, 57);',
      '--dsw-alias-bg-base: rgb(248, 247, 244);',
      '--dsw-alias-label-primary-bluish: var(--dsw-static-phoenix-orange-600);',
      '--dsw-specific-phoenix-accent: var(--dsw-static-phoenix-orange-500);',
    ]],
    ['packages/client/ui-theme/src/client/styles.ts', [
      "import designPlatform from '../styles/design-platform.css?inline'",
      "['design-platform.css', designPlatform]",
    ]],
    ['apps/web/index.html', ['name="phoenix-ui" content="modern-orange"']],
  ]
  // The visual sources alone are insufficient: stale tsdown client bundles can
  // still serve an older unstyled shell after an otherwise successful build.
  // These exact custom-property names are embedded by the CSS virtual loader
  // into each compiled plugin's lib/client.js; they survive minification.
  const compiled = [
    ['packages/client/ui-sidebar/lib/client.js', ['--phoenix-side-ember', '--phoenix-side-outline']],
    ['packages/client/ui-conversation/lib/client.js', ['--dsh-chat-content-width', 'unifiedHeader']],
    ['packages/client/ui-theme/lib/client.js', ['--dsw-font-family', '--ds-ease-in-out']],
  ]
  const missing = []
  for (const [path, fragments] of compiled) {
    const file = resolve(root, path)
    if (!existsSync(file)) {
      missing.push(`${path}: missing compiled browser theme`)
      continue
    }
    const body = readFileSync(file, 'utf8')
    for (const fragment of fragments) {
      if (!body.includes(fragment)) missing.push(`${path}: missing compiled style ${fragment}`)
    }
  }
  for (const [path, fragments] of required) {
    const file = resolve(root, path)
    if (!existsSync(file)) {
      missing.push(`${path}: missing theme source`)
      continue
    }
    const body = readFileSync(file, 'utf8')
    for (const fragment of fragments) {
      if (!body.includes(fragment)) missing.push(`${path}: missing ${fragment}`)
    }
  }
  const client = resolve(root, 'apps/web/dist/index.html')
  if (!existsSync(client) || readFileSync(client, 'utf8').trim().length < 100) {
    missing.push('apps/web/dist/index.html: missing built web entry')
  }
  if (missing.length > 0) {
    throw new Error(`Phoenix visual integrity check failed; update must not activate:\n${missing.join('\n')}`)
  }
  return true
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyPhoenixVisualBaseline(resolve(process.cwd()))
  console.log('[PHOENIX THEME] verified approved colors, collapsed icon rail, compact header and web build')
}
