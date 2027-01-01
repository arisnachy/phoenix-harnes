// Real browser geometry for the actual TaskCenter component, using only synthetic rows.
// The independent Host RPC unit test verifies that the shape comes from the durable ledger.
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { REPO_ROOT } from './support.ts'

it('shows all four initiatives on wide screens and keeps mobile tabs and controls readable', async () => {
  const root = fileURLToPath(new URL('./fixtures/finix-task-center-layout', import.meta.url))
  const server = await createServer({ root, configFile: false, esbuild: { jsx: 'automatic' },
    resolve: { alias: { react: resolve(REPO_ROOT, 'apps/web/node_modules/react'),
      'react-dom': resolve(REPO_ROOT, 'apps/web/node_modules/react-dom'),
      '@phoenix-ai/dsh-client-runtime/client': resolve(REPO_ROOT, 'packages/client/runtime/src/client/finix-resident-observation.ts') } },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [REPO_ROOT] } } })
  try {
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw Error('Missing isolated browser test port')
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1200, height: 1000 }, locale: 'es-DO' })
      const errors: string[] = []
      page.on('pageerror', (error) => { errors.push(error.message) })
      await page.goto(`http://127.0.0.1:${address.port}`)
      await page.getByText('Comparar rendimiento de herramientas').waitFor()
      const dialog = page.locator('[aria-labelledby="phoenix-tasks-title"]')
      const desktop = await dialog.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const cards = [...element.querySelectorAll('li')].map(card => card.getBoundingClientRect())
        return { count: cards.length, rows: cards.map(card => Math.round(card.top)),
          visible: cards.every(card => card.top >= bounds.top && card.bottom <= bounds.bottom),
          overflow: element.scrollWidth > element.clientWidth + 1 }
      })
      expect(desktop.count).toBe(4)
      expect(desktop.rows[0]).toBe(desktop.rows[1])
      expect(desktop.rows[2]).toBe(desktop.rows[3])
      expect(desktop.rows[0]).not.toBe(desktop.rows[2])
      expect(desktop.visible).toBe(true)
      expect(desktop.overflow).toBe(false)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => dialog.locator('nav').evaluate(nav => nav.clientHeight)).toBeGreaterThanOrEqual(44)
      const mobile = await dialog.evaluate((element) => {
        const nav = element.querySelector('nav')
        if (!nav) throw Error('Tabs missing')
        const bounds = nav.getBoundingClientRect()
        const cards = [...element.querySelectorAll('li')]
        const tops = cards.map(card => Math.round(card.getBoundingClientRect().top))
        return { count: cards.length, distinctRows: new Set(tops).size,
          overflow: element.scrollWidth > element.clientWidth + 1 || cards.some(card => card.scrollWidth > card.clientWidth + 1),
          clippedTabs: [...nav.querySelectorAll('button')].some((button) => {
            const rect = button.getBoundingClientRect()
            return rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1 || rect.height < 44
          }) }
      })
      expect(mobile).toEqual({ count: 4, distinctRows: 4, overflow: false, clippedTabs: false })
      await dialog.locator('li').last().getByRole('button', { name: 'Reanudar' }).scrollIntoViewIfNeeded()
      expect(await dialog.locator('li').last().getByRole('button', { name: 'Reanudar' }).isVisible()).toBe(true)
      expect(await dialog.getByRole('button', { name: 'Editar', exact: true }).count()).toBe(0)
      await page.goto(`http://127.0.0.1:${address.port}/?resident=1`)
      const resident = dialog.locator('[data-state="reduced"]')
      await resident.getByText('Inventario reducido', { exact: true }).waitFor()
      expect(await resident.getByText('253', { exact: true }).isVisible()).toBe(true)
      expect(await resident.getByText('406', { exact: true }).isVisible()).toBe(true)
      expect(await resident.getByText(/802 a 253/).isVisible()).toBe(true)
      expect(await resident.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      expect(await dialog.getByText(/"identity":/).count()).toBe(0)
      await page.setViewportSize({ width: 1200, height: 1000 })
      expect(await resident.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      await page.goto(`http://127.0.0.1:${address.port}/?sidebar=1`)
      await page.getByText('Comparar rendimiento de herramientas').waitFor()
      expect(await dialog.evaluate(el => Math.round(el.getBoundingClientRect().left))).toBe(240)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect.poll(() => dialog.evaluate(el => Math.round(el.getBoundingClientRect().left))).toBe(0)
      expect(await dialog.evaluate(el => el.clientWidth)).toBe(390)
      expect(errors).toEqual([])
    } finally { await browser.close() }
  } finally { await server.close() }
}, 60_000)
