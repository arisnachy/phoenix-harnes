// Real native Web conversation, keyless replay, synthetic data only. No tool calls.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type { ReplayOverrideDoc } from '@phoenix-ai/dsh-llm-replay'
import { settingsNamespace } from '@phoenix-ai/dsh-settings'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, REPO_ROOT } from './support.ts'

it('renders and interacts with native Flow V1 preview at desktop and phone widths', async () => {
  const artifacts = join(REPO_ROOT, '.artifacts')
  await mkdir(artifacts, { recursive: true })
  const temporary = await mkdtemp(join(artifacts, 'flow-simulation-replay-'))
  try {
    // Read a JSON fixture only, never import a Client package into Host tests.
    const raw = await readFile(join(REPO_ROOT, 'packages/client/ui-conversation/tests/fixtures/flow-simulation.json'), 'utf8')
    const response = '```generative-ui\n' + raw + '\n```'
    const replay: ReplayOverrideDoc = [{ kind: 'chunks', chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: response },
      { type: 'block-end', index: 0, block: { type: 'text', text: response } },
      { type: 'usage', usage: { inputTokens: 50, outputTokens: 400 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ] }]
    const override = join(temporary, 'replay.override.json')
    await writeFile(override, JSON.stringify(replay))
    const scaffold = await launchWebScaffold({
      replayFixture: join(temporary, 'override-only.jsonl'), replayOverride: override,
      replayContextWindow: 100_000, paceMs: 15,
    })
    try {
      const browser = await chromium.launch()
      try {
        const page = await newEnglishPage(browser)
        const tripwire = watchConsole(page)
        const external: string[] = []
        const ownOrigin = new URL(scaffold.baseUrl).origin
        await page.route('**/*', async (route) => {
          const url = new URL(route.request().url())
          if (url.origin === ownOrigin || url.protocol === 'data:' || url.protocol === 'blob:') await route.continue()
          else { external.push(url.origin); await route.abort() }
        })
        await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
        await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
        await connectFreshWorkspace(page, scaffold.workspaceCwd, 'flow-ui-fictional')
        // The isolated Host owns this test preference; labels authored in the
        // fixture remain as written while the UI changes language.
        await scaffold.ctx.settings.update(settingsNamespace('locale'), { preference: 'es' })
        const requestsBefore = external.length
        const settled = scaffold.whenTurnSettled(30_000)
        const composer = page.locator('textarea').first()
        await composer.fill('Previsualiza el escenario ficticio de reposición sin ejecutar recetas.')
        await composer.press('Enter')
        const preview = page.locator('[data-generative-ui="flow_simulation"]')
        await preview.waitFor({ timeout: 30_000 })
        const sessionId = await settled
        const session = scaffold.ctx.sessions.get(sessionId)
        if (session === undefined) throw Error('Synthetic replay has no session')
        const callsBefore = session.events.filter(event => event.type === 'tool/call').length
        const messagesBefore = session.events.filter(event => event.type === 'user/message').length
        expect(callsBefore).toBe(0)
        await expect.poll(() => preview.getByText('Solo simulación', { exact: true }).isVisible()).toBe(true)
        const stock = preview.getByRole('spinbutton', { name: 'Existencias' })
        expect(await preview.getByText('Sí', { exact: true }).isVisible()).toBe(true)
        expect(await preview.locator('[data-node-id="restock"]').getAttribute('data-node-status')).toBe('hypothetical')
        async function readPreviewTheme(): Promise<{ background: string; contrast: number }> {
          return await preview.evaluate((element) => {
            const style = getComputedStyle(element)
            const luminance = (color: string): number => {
              const channels = color.match(/\d+(?:\.\d+)?/g)?.slice(0, 3).map(Number) ?? []
              const linear = channels.map(channel => channel / 255).map(value =>
                value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
              return (linear[0] ?? 0) * 0.2126 + (linear[1] ?? 0) * 0.7152 + (linear[2] ?? 0) * 0.0722
            }
            const bg = luminance(style.backgroundColor)
            const fg = luminance(style.color)
            return { background: style.backgroundColor, contrast: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) }
          })
        }
        await page.setViewportSize({ width: 1280, height: 1100 })
        await preview.evaluate(element => element.scrollIntoView({ block: 'center' }))
        const lightTheme = await readPreviewTheme()
        expect(lightTheme.background).not.toBe('rgba(0, 0, 0, 0)')
        expect(lightTheme.contrast).toBeGreaterThanOrEqual(4.5)
        await page.screenshot({ path: join(artifacts, 'flow-simulation-desktop-1280-viewport.png'), animations: 'disabled' })
        await stock.fill('120')
        expect(await preview.getByText('No', { exact: true }).isVisible()).toBe(true)
        expect(await preview.getByText('Sin calcular', { exact: true }).isVisible()).toBe(true)
        expect(await preview.locator('[data-node-id="restock"]').getAttribute('data-node-status')).toBe('skipped')
        await page.setViewportSize({ width: 390, height: 844 })
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
        await scaffold.ctx.settings.update(settingsNamespace('ui-theme'), { preference: 'dark' })
        await expect.poll(async () => (await readPreviewTheme()).background).not.toBe(lightTheme.background)
        const darkTheme = await readPreviewTheme()
        expect(darkTheme.background).not.toBe('rgba(0, 0, 0, 0)')
        expect(darkTheme.contrast).toBeGreaterThanOrEqual(4.5)
        expect(await preview.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
        expect((await preview.boundingBox())?.width).toBeLessThanOrEqual(390)
        await preview.evaluate(element => element.scrollIntoView({ block: 'start' }))
        await page.screenshot({ path: join(artifacts, 'flow-simulation-mobile-width-390-viewport.png'), animations: 'disabled' })
        const footer = preview.locator('footer')
        await footer.evaluate(element => element.scrollIntoView({ block: 'center' }))
        expect(await footer.evaluate((element) => {
          const box = element.getBoundingClientRect()
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          return !!hit && element.contains(hit)
        })).toBe(true)
        await page.screenshot({ path: join(artifacts, 'flow-simulation-mobile-width-390-detail.png'), animations: 'disabled' })
        await stock.fill('')
        expect(await preview.getByRole('alert').isVisible()).toBe(true)
        expect(await preview.locator('[data-flow-outputs]').count()).toBe(0)
        await preview.getByRole('button', { name: 'Restablecer' }).focus()
        await page.keyboard.press('Enter')
        expect(await stock.inputValue()).toBe('75')
        expect(await preview.getAttribute('data-execution-authorized')).toBe('false')
        expect(await preview.getAttribute('data-effects-executed')).toBe('0')
        expect(session.events.filter(event => event.type === 'tool/call').length).toBe(callsBefore)
        expect(session.events.filter(event => event.type === 'user/message').length).toBe(messagesBefore)
        expect(external.slice(requestsBefore)).toEqual([])
        expect(tripwire.pageErrors).toEqual([])
      } finally { await browser.close() }
    } finally { await scaffold.close() }
  } finally { await rm(temporary, { recursive: true, force: true }) }
})
