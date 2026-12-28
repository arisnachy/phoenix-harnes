import { readFileSync } from 'node:fs'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Use the actual module declarations and the nested browser/receipt structure.
// A zero-sized jsdom box cannot detect this clipping or overlap regression.
const chatCss = new URL('../../../packages/client/ui-conversation/src/client/chat/', import.meta.url)
const moduleCss = (name: string) => readFileSync(new URL(name, chatCss), 'utf8')
  .replaceAll(':global([data-browser-workspace-active])', '[data-browser-workspace-active]')

describe('MiniBrowser compact transcript layout', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch({ args: ['--disable-gpu'] })
  })
  afterAll(async () => { await browser.close() })

  it.each([720, 340])('keeps a pending page in flow at width %i, with room for subsequent messages', async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } })
    try {
      await page.setContent([
        '<style>* { box-sizing: border-box } body { margin: 0; font: 14px sans-serif }</style>',
        '<main class="browserWorkspace" data-activity-open="true">',
        '<div class="browserPane"><span hidden></span><div class="inline">',
        '<section class="browser" data-browser-pending="true">',
        '<div class="titlebar"><span class="brand">Navegador de Kira</span><span class="grow"></span>',
        '<button>Fijar</button><button>Ampliar</button><button>Cerrar</button></div>',
        '<div class="viewport"><div class="loading"><div class="welcome"><span class="mark"></span>',
        '<strong>Abriendo la página.</strong><span>Todavía no se ha comprobado ninguna página.</span>',
        '</div></div></div></section></div></div>',
        '<aside class="activityPane">Actividad del agente</aside></main>',
        '<article id="following">La respuesta siguiente del agente.</article>',
      ].join(''))
      await page.addStyleTag({ content: moduleCss('ToolActivityFlow.module.css') })
      await page.addStyleTag({ content: moduleCss('MiniBrowser.module.css') })
      const geometry = () => page.evaluate(() => {
        const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
        const card = rect('.browser')
        const pane = rect('.browserPane')
        const next = rect('#following')
        return { cardHeight: card.height, overflow: card.bottom - pane.bottom, overlap: card.bottom - next.top }
      })
      const pending = await geometry()
      expect(pending.overflow).toBeLessThanOrEqual(0.5)
      expect(pending.overlap).toBeLessThanOrEqual(0.5)
      expect(pending.cardHeight).toBeLessThanOrEqual(164)
      // Opening advanced navigation controls increases natural height instead
      // of clipping controls or pushing them across the next message.
      await page.locator('.viewport').evaluate((node) => {
        const toolbar = document.createElement('form')
        toolbar.className = 'toolbar'
        toolbar.innerHTML = '<input aria-label="Dirección web"><button>Ir</button>'
        node.before(toolbar)
      })
      const tools = await geometry()
      expect(tools.cardHeight).toBeGreaterThan(pending.cardHeight)
      expect(tools.overflow).toBeLessThanOrEqual(0.5)
      expect(tools.overlap).toBeLessThanOrEqual(0.5)
      // A real page keeps normal viewport sizing rather than the pending cap.
      await page.locator('.browser').evaluate((node) => {
        node.removeAttribute('data-browser-pending')
        node.closest('.browserWorkspace')!.setAttribute('data-browser-workspace-visible', 'true')
      })
      const live = await geometry()
      expect(live.cardHeight).toBeGreaterThan(164)
      expect(live.overlap).toBeLessThanOrEqual(0.5)
    } finally {
      await page.close()
    }
  })
})
