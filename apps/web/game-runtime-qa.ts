import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { chromium, type Browser, type Page, type Locator } from 'playwright'
import { sandboxDocument } from '../../packages/client/ui-conversation/src/client/chat/artifact-sandbox-document.ts'
import { gameWindowDocument } from '../../packages/client/ui-conversation/src/client/chat/game-window-document.ts'

type Surface = 'desktop' | 'mobile' | 'external'
interface Probe {
  surface: Surface
  passed: boolean
  evidence: string[]
  failure?: string
}
interface RuntimeReceipt {
  sourceSha256: string
  browserPlaybackVerified: boolean
  visualQualityVerified: false
  releaseCertified: false
  probes: Probe[]
  failure?: string
}
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')
const permittedKey = /^(?:Arrow(?:Left|Right|Up|Down)|Space|Enter|[a-zA-Z0-9])$/u

function keyboardContract(html: string): string | undefined {
  const block = /<script\b[^>]*\bid\s*=\s*["']phoenix-game-manifest["'][^>]*>([\s\S]*?)<\/script\s*>/iu.exec(html)?.[1]
  if (!block) return undefined
  try {
    const manifest = JSON.parse(block) as { runtimeQA?: { keyboard?: unknown } }
    const key = manifest.runtimeQA?.keyboard
    return typeof key === 'string' && permittedKey.test(key) ? key : undefined
  } catch { return undefined }
}

async function stateOf(locator: Locator): Promise<string> {
  const state = await locator.textContent()
  if (state === null || !state.trim()) throw new Error('The visible gameplay state is empty.')
  return state.trim()
}

async function waitForState(page: Page, state: Locator, predicate: (phase: string | null, text: string) => boolean): Promise<void> {
  for (let attempt = 0; attempt < 25; attempt++) {
    if (predicate(await state.getAttribute('data-phoenix-phase'), await stateOf(state))) return
    await page.waitForTimeout(40)
  }
  throw new Error('The visible game state did not respond to the real input.')
}

async function checkResponsive(frame: ReturnType<Page['frameLocator']>, iframe: Locator): Promise<void> {
  const rectangle = await iframe.boundingBox()
  if (!rectangle) throw new Error('The game iframe is not visible.')
  const bounds = await frame.locator('html').evaluate((root) => {
    const body = root.querySelector('body')
    const width = root.clientWidth
    const height = root.clientHeight
    const over = [...root.querySelectorAll('main,canvas,[data-phoenix-game-start],[data-phoenix-game-action],[data-phoenix-game-state],[data-phoenix-game-restart]')]
      .filter(node => node.getClientRects().length > 0)
      .some((node) => {
        const rect = node.getBoundingClientRect()
        return rect.left < -2 || rect.right > width + 2 || rect.top < -2 || rect.bottom > height + 2
      })
    return { width, height, over, scrollWidth: Math.max(root.scrollWidth, body?.scrollWidth ?? 0),
      scrollHeight: Math.max(root.scrollHeight, body?.scrollHeight ?? 0) }
  })
  if (bounds.over || bounds.width > rectangle.width + 2 || bounds.height > rectangle.height + 2
    || bounds.scrollWidth > bounds.width + 2 || bounds.scrollHeight > bounds.height + 2) {
    throw new Error('Game content overflows its responsive viewport.')
  }
}

async function capture(page: Page): Promise<string> {
  return hash(await page.screenshot({ animations: 'disabled', timeout: 2500 }))
}

/** Exercise actual trusted input against the same opaque sandbox used by the chat/external game viewers. */
async function probe(browser: Browser, documentHtml: string, keyboard: string, surface: Surface): Promise<Probe> {
  const mobile = surface === 'mobile'
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1024, height: 720 }
  const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, offline: true,
    serviceWorkers: 'block', acceptDownloads: false })
  const evidence: string[] = []
  try {
    await context.route('**/*', route => route.abort())
    const page = await context.newPage()
    page.setDefaultTimeout(1800)
    const errors: string[] = []
    page.on('pageerror', (error) => { errors.push(error.message.slice(0, 200)) })
    page.on('popup', (popup) => { void popup.close() })
    await page.setContent(gameWindowDocument('Phoenix runtime QA', documentHtml), { waitUntil: 'load' })
    const iframe = page.locator('iframe')
    // The inline candidate uses an in-chat bounded viewport; external fills its own window.
    if (surface !== 'external') await iframe.evaluate((frame) => { frame.style.height = '460px'; frame.style.maxHeight = '85dvh' })
    const frame = page.frameLocator('iframe')
    const state = frame.locator('[data-phoenix-game-state]')
    const start = frame.locator('[data-phoenix-game-start]')
    const action = frame.locator('[data-phoenix-game-action]')
    const restart = frame.locator('[data-phoenix-game-restart]')
    await start.waitFor({ state: 'visible' })
    await state.waitFor({ state: 'visible' })
    if (await state.getAttribute('data-phoenix-phase') !== 'title') throw new Error('Game did not start at its title state.')
    await checkResponsive(frame, iframe)
    const titleScreenshot = await capture(page)
    if (mobile) await start.tap()
    else await start.click()
    await waitForState(page, state, phase => phase === 'playing')
    evidence.push('start:' + (mobile ? 'touch' : 'click') + ':' + await capture(page))
    if (evidence[0]?.endsWith(titleScreenshot)) throw new Error('Start did not visibly change the game.')
    const before = await stateOf(state)
    const beforeScreenshot = await capture(page)
    if (mobile) {
      await action.tap()
    } else {
      // The real click focused the sandbox. Send a native keyboard event from the page,
      // not a synthetic dispatchEvent in the game.
      if (!await iframe.evaluate(frame => frame.ownerDocument.activeElement === frame)) throw new Error('Game iframe did not acquire focus.')
      await page.keyboard.press(keyboard)
    }
    await waitForState(page, state, (phase, text) => phase === 'playing' && text !== before)
    const afterScreenshot = await capture(page)
    if (afterScreenshot === beforeScreenshot) throw new Error('Gameplay input did not visibly change the game.')
    evidence.push('interaction:' + (mobile ? 'touch' : 'keyboard') + ':' + afterScreenshot)
    // A real responsive game must fit its own viewport, not expand or hide controls.
    await checkResponsive(frame, iframe)
    const bounds = await restart.boundingBox()
    if (!bounds || bounds.x < 0 || bounds.y < 0 || bounds.x + bounds.width > viewport.width + 1
      || bounds.y + bounds.height > viewport.height + 1) throw new Error('Restart control is outside the visible viewport.')
    if (mobile) await restart.tap()
    else await restart.click()
    await waitForState(page, state, (phase, text) => phase === 'title' || (phase === 'playing' && text === before))
    evidence.push('restart:' + await capture(page))
    if (errors.length || await frame.locator('[data-phoenix-game-error]').count()) {
      throw new Error('Browser runtime error: ' + (errors[0] ?? 'game diagnostic alert'))
    }
    return { surface, passed: true, evidence }
  } catch (error) {
    return { surface, passed: false, evidence, failure: error instanceof Error ? error.message.slice(0, 300) : 'Unknown browser failure' }
  } finally {
    await context.close()
  }
}

/** Independent runtime receipt; this never certifies art, audio, level design or release quality. */
export async function verifyGameRuntime(html: string): Promise<RuntimeReceipt> {
  const base = { sourceSha256: hash(html), visualQualityVerified: false, releaseCertified: false } as const
  const keyboard = keyboardContract(html)
  if (keyboard === undefined) return { ...base, browserPlaybackVerified: false, probes: [],
    failure: 'Missing runtimeQA.keyboard and visible start/state/action/restart contract; runtime is unverified.' }
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true, args: ['--disable-gpu'] })
  try {
    const documentHtml = sandboxDocument(html, true, true)
    const probes: Probe[] = []
    for (const surface of ['desktop', 'mobile', 'external'] as const) probes.push(await probe(browser, documentHtml, keyboard, surface))
    return { ...base, browserPlaybackVerified: probes.every(result => result.passed), probes }
  } finally { await browser.close() }
}

async function main(): Promise<void> {
  const file = process.argv[2]
  if (!file || !file.toLowerCase().endsWith('.html')) throw new Error('Usage: pnpm exec tsx apps/web/game-runtime-qa.ts GAME.html')
  const bytes = await readFile(file)
  if (bytes.length === 0 || bytes.length > 16 * 1024 * 1024) throw new Error('Game must be a bounded self-contained HTML file.')
  const result = await verifyGameRuntime(bytes.toString('utf8'))
  console.log(JSON.stringify(result, null, 2))
  if (!result.browserPlaybackVerified) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
