import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { describe, expect, it } from 'vitest'

const inputCss = readFileSync(
  new URL('../../../packages/client/ui-conversation/src/client/skeleton/InputBar.module.css', import.meta.url),
  'utf8',
)
const modelCss = readFileSync(
  new URL('../../../packages/client/ui-model-selection/src/client/ModelSelect.module.css', import.meta.url),
  'utf8',
)

// Keep module namespaces distinct while exercising the production declarations in a real layout engine.
function scopedCss(css: string, prefix: string): string {
  return css.replace(/\.([a-zA-Z_][\w-]*)/gu, (_, name: string) => '.' + prefix + '-' + name)
}

describe('composer model selector width', () => {
  it('keeps the control row height independent of a long model name without clipping actions', async () => {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1024, height: 600 } })
      await page.setContent(`
        <style>
        *, *::before, *::after { box-sizing: border-box; }
        body { font-family: Arial, sans-serif }
        .fixture { --dsh-composer-card-max-width: 800px; --dsh-composer-side-clearance: 0px; width: 800px; }
        ${scopedCss(inputCss, 'c')}
        ${scopedCss(modelCss, 'm')}
        </style>
        <div class="fixture">
          <div class="c-card">
            <textarea aria-label="Message" style="width:100%;height:28px"></textarea>
            <div class="c-row">
              <div class="c-tools"><span style="width:286px;height:28px;flex:none">Workspace Write</span></div>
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
        fixture.style.width = width + 'px'
        const label = document.querySelector<HTMLElement>('.m-triggerLabel')!
        label.textContent = name
        const bounds = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect()
        const row = bounds('.c-row')
        const tools = bounds('.c-tools')
        const right = bounds('.c-trailing')
        const send = bounds('[aria-label="Send"]')
        const model = bounds('.m-trigger')
        const modelRoot = bounds('.m-root')
        return {
          height: row.height, toolRow: tools.top < right.bottom && right.top < tools.bottom,
          controlsInside: model.left >= row.left && send.right <= row.right,
          unusedModelSpace: modelRoot.width - model.width,
          nonOverlap: model.right <= send.left, labelTruncated: label.scrollWidth > label.clientWidth,
        }
      }, { width, name })
      const long = 'Qwen4-35B-A3B · Swift PHOENIX Academy 185 · Local NVIDIA RTX 3060'
      for (const width of [800, 640, 400]) {
        const short = await measure(width, 'Qwen')
        const full = await measure(width, long)
        expect(full.height, 'row height at ' + width + 'px').toBe(short.height)
        expect(full.toolRow, 'toolbar row at ' + width + 'px').toBe(short.toolRow)
        expect(full.controlsInside).toBe(true)
        expect(full.nonOverlap).toBe(true)
        expect(full.unusedModelSpace).toBeLessThanOrEqual(1)
        expect(full.labelTruncated).toBe(true)
      }
    } finally {
      await browser.close()
    }
  })
})
