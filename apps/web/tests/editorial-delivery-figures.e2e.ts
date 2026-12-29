import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../../../packages/client/ui-conversation/src/client/chat/UniversalArtifactSurface.module.css', import.meta.url), 'utf8')

const figure = (title: string) => `<figure class="deliveryFigure" data-delivery-figure-kind="chart" data-delivery-figure-size="compact">
  <div class="figureControls"><button class="figureScale">Expand</button></div>
  <svg role="img" viewBox="0 0 640 330" aria-label="${title}"><rect x="70" y="30" width="120" height="220" fill="#2563eb"/></svg>
  <figcaption>${title}</figcaption><p class="figureNote">Source: synthetic dataset, units: seconds</p></figure>`

describe('editorial delivery figures', () => {
  it('fits charts in the manuscript, forms panels, and expands only on request', async () => {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1000, height: 720 } })
      await page.setContent(`<style>*{box-sizing:border-box}body{margin:0}.paper{width:800px;max-width:100%}${css}</style>
        <article class="paper deliveryDocument">${figure('Single')}
          <div class="figureGrid" data-delivery-figure-grid>${figure('Panel a')}${figure('Panel b')}</div></article>`)
      const measure = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.deliveryFigure')].map((node) => {
        const box = node.getBoundingClientRect()
        const plot = node.querySelector('svg')!.getBoundingClientRect()
        return { width: box.width, height: box.height, top: box.top, left: box.left,
          plotHeight: plot.height, overflow: node.scrollWidth > node.clientWidth + 1 }
      }))
      const compact = await measure()
      expect(compact[0]?.width).toBeLessThanOrEqual(400)
      expect(compact[0]?.plotHeight).toBeLessThanOrEqual(205)
      expect(compact[0]?.height).toBeLessThan(330)
      expect(compact[1]?.top).toBe(compact[2]?.top)
      expect(compact[1]?.left).toBeLessThan(compact[2]?.left ?? 0)
      await page.evaluate(() => document.querySelector<HTMLElement>('.figureGrid figure')!.dataset.deliveryFigureSize = 'expanded')
      const expanded = await measure()
      expect(expanded[1]?.width).toBeGreaterThan(600)
      expect(expanded[2]?.width).toBeLessThanOrEqual(400)
      await page.setViewportSize({ width: 320, height: 640 })
      const mobile = await measure()
      expect(mobile.every(item => item.width <= 320 && !item.overflow)).toBe(true)
    } finally { await browser.close() }
  })
})
