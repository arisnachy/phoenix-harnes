import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'

const rootCss = readFileSync(
  new URL('../../../packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css', import.meta.url),
  'utf8',
)
const inputCss = readFileSync(
  new URL('../../../packages/client/ui-conversation/src/client/skeleton/InputBar.module.css', import.meta.url),
  'utf8',
)
const modelCss = readFileSync(
  new URL('../../../packages/client/ui-model-selection/src/client/ModelSelect.module.css', import.meta.url),
  'utf8',
)

const permissionCss = readFileSync(
  new URL('../../../packages/client/ui-conversation/src/client/skeleton/PermissionSelect.module.css', import.meta.url),
  'utf8',
)

// Keep module namespaces distinct while exercising the production declarations in a real layout engine.
function scopedCss(css: string, prefix: string): string {
  return css.replace(/\.([a-zA-Z_][\w-]*)/gu, (_, name: string) => '.' + prefix + '-' + name)
}

describe('composer model selector width', () => {
  it('renders full model names and reflows controls without stretching the composer', async () => {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1024, height: 600 } })
      await page.setContent(`
        <style>
        *, *::before, *::after { box-sizing: border-box; }
        body { font-family: Arial, sans-serif }
        .fixture { width: 800px; }
        ${scopedCss(rootCss, 'r')}
        ${scopedCss(inputCss, 'c')}
        ${scopedCss(modelCss, 'm')}
        ${scopedCss(permissionCss, 'p')}
        </style>
        <div class="fixture r-root" data-phase="active">
          <div class="c-card">
            <textarea aria-label="Message" style="width:100%;height:28px"></textarea>
            <div class="c-row">
              <div class="c-tools">
                <button class="c-add" aria-label="Commands">+</button>
                <button class="c-add" aria-label="Attachments">A</button>
                <button class="c-add" aria-label="Screen">S</button>
                <button class="c-add" aria-label="Camera">C</button>
                <div class="c-modes">
                  <button class="p-trigger" aria-label="Access mode">
                    <span class="p-triggerIcon" style="width:14px">S</span>
                    <span class="p-triggerLabel">Escritura en el espacio de trabajo</span>
                    <span class="p-chevron" style="width:14px">&#9662;</span>
                  </button>
                </div>
              </div>
              <div class="c-trailing">
                <div style="display:contents">
                  <div class="m-root">
                    <button class="m-trigger" aria-label="Select model">
                      <span style="width:19px;flex:none">◈</span>
                      <span class="m-triggerLabel">Qwen</span>
                      <span class="m-strataActive">ϟ Strata</span>
                      <span class="m-chevron" style="width:14px">&#9662;</span>
                    </button>
                  </div>
                </div>
                <button style="flex:none;width:28px;height:28px" aria-label="Context">C</button>
                <button style="flex:none;width:24px;height:28px" aria-label="Voice options">V</button>
                <button style="flex:none;width:34px;height:34px" aria-label="Voice">M</button>
                <button style="flex:none;width:34px;height:34px" aria-label="Send">↑</button>
              </div>
            </div>
          </div>
        </div>
      `)
      const measure = async (width: number, name: string) => page.evaluate(({ width, name }) => {
        const fixture = document.querySelector<HTMLElement>('.fixture')!
        fixture.style.width = String(width) + 'px'
        const label = document.querySelector<HTMLElement>('.m-triggerLabel')!
        label.textContent = name
        const bounds = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect()
        const row = bounds('.c-row')
        const card = bounds('.c-card')
        const textarea = bounds('textarea')
        const labelRect = label.getBoundingClientRect()
        const occupied = [...document.querySelectorAll<HTMLElement>('.c-tools button, .c-trailing button')]
          .map(node => node.getBoundingClientRect())
        const noOverlaps = occupied.every((a, index) => occupied.slice(index + 1).every(b =>
          a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1))
        const tools = bounds('.c-tools')
        const right = bounds('.c-trailing')
        const send = bounds('[aria-label="Send"]')
        const model = bounds('.m-trigger')
        const modelRoot = bounds('.m-root')
        return {
          height: row.height, labelHeight: labelRect.height, toolRow: tools.top < right.bottom && right.top < tools.bottom,
          cardWidth: card.width, textareaWidth: textarea.width, rowWidth: row.width,
          noOverlaps, fullLabel: label.scrollWidth <= label.clientWidth + 1 && label.scrollHeight <= label.clientHeight + 1,
          labelContained: labelRect.left >= model.left && labelRect.right <= model.right + 1 && labelRect.bottom <= model.bottom + 1,
          controlsInside: occupied.every(rect =>
            rect.left >= row.left && rect.right <= row.right + 1 && rect.top >= row.top && rect.bottom <= row.bottom + 1),
          unusedModelSpace: modelRoot.width - model.width,
          permissionVisible: (() => {
            const permission = document.querySelector<HTMLElement>('.p-triggerLabel')!
            return permission.scrollWidth <= permission.clientWidth + 1
              && permission.scrollHeight <= permission.clientHeight + 1 && permission.clientWidth > 0
          })(),
          nonOverlap: model.right <= send.left + 1 || model.bottom <= send.top + 1,
          labelTruncated: label.scrollWidth > label.clientWidth + 1,
        }
      }, { width, name })
      const long = 'Qwen4-35B-A3B · Swift PHOENIX Academy 185'
      await page.setViewportSize({ width: 1200, height: 600 })
      await page.evaluate(() => {
        document.querySelector<HTMLElement>('.fixture')!.dataset.phase = 'hero'
        document.querySelector<HTMLElement>('.p-triggerLabel')!.textContent = 'Acceso completo'
      })
      const hero = await measure(1100, long)
      await page.evaluate(() => { document.querySelector<HTMLElement>('.fixture')!.dataset.phase = 'active' })
      const active = await measure(1100, long)
      expect(hero.cardWidth).toBe(1000)
      expect(active.cardWidth).toBe(hero.cardWidth)
      expect(active.labelHeight).toBe(hero.labelHeight)
      expect(active.labelHeight).toBeLessThanOrEqual(16)
      expect(active.noOverlaps).toBe(true)
      await page.evaluate(() => {
        document.querySelector<HTMLElement>('.p-triggerLabel')!.textContent = 'Escritura en el espacio de trabajo'
      })
      const extraLong = long + ' · Local NVIDIA RTX 3060 / ' + 'a'.repeat(120)
      for (const width of [1000, 800, 640, 400, 320]) {
        const short = await measure(width, 'Qwen')
        for (const name of [long, extraLong]) {
          const full = await measure(width, name)
          expect(full.cardWidth, 'card width at ' + String(width) + 'px').toBe(short.cardWidth)
          expect(full.textareaWidth, 'textarea width at ' + String(width) + 'px').toBe(short.textareaWidth)
          expect(full.rowWidth, 'toolbar width at ' + String(width) + 'px').toBe(short.rowWidth)
          expect(full.controlsInside).toBe(true)
          expect(full.nonOverlap).toBe(true)
          expect(full.noOverlaps).toBe(true)
          expect(full.permissionVisible).toBe(true)
          expect(full.unusedModelSpace).toBeLessThanOrEqual(1)
          expect(full.labelTruncated).toBe(false)
          expect(full.fullLabel).toBe(true)
          expect(full.labelContained).toBe(true)
          if (width >= 800 && name === long) {
            expect(full.toolRow).toBe(true)
            expect(full.height).toBe(short.height)
          }
        }
      }
    } finally {
      await browser.close()
    }
  })
})
