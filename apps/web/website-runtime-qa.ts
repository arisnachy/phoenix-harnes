import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { sandboxDocument } from '../../packages/client/ui-conversation/src/client/chat/artifact-sandbox-document.ts'

interface WebsiteProbe {
  width: number
  issues: string[]
  images: number
  screenshotSha256?: string
}

type ScreenshotCapture = (width: number, bytes: Buffer) => Promise<void>

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')
const escapedAttribute = (source: string): string => source.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;')
  .replace(/</gu, '&lt;').replace(/>/gu, '&gt;')

async function probe(
  browser: Browser, html: string, width: number, height: number, capture?: ScreenshotCapture,
): Promise<WebsiteProbe> {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: width < 600, offline: true, acceptDownloads: false,
  })
  const issues: string[] = []
  try {
    const frameDocument = sandboxDocument(html, true, false, false, true)
    const fixtureUrl = 'https://phoenix-qa.invalid/'
    const fixture = '<iframe title="Website QA" sandbox="allow-scripts" srcdoc="' + escapedAttribute(frameDocument)
      + '" style="width:100%;height:100%;border:0"></iframe><style>html,body{margin:0;width:100%;height:100%}</style>'
    let served = false
    await context.route('**/*', (route) => {
      if (!served && route.request().url() === fixtureUrl && route.request().isNavigationRequest()) {
        served = true
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture })
      }
      return route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(2500)
    page.on('pageerror', () => { if (!issues.includes('script-error')) issues.push('script-error') })
    page.on('popup', (popup) => { void popup.close() })
    await page.goto(fixtureUrl, { waitUntil: 'load' })
    const frame = page.frameLocator('iframe')
    const root = frame.locator('html')
    await root.waitFor({ state: 'attached' })
    const observed = await root.evaluate((element) => {
      const doc = element.ownerDocument
      const images = [...doc.images]
      const controls = [...doc.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:not([type=hidden]),select,textarea')]
      const links = [...doc.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].filter(link => link.getAttribute('href') !== '#')
      const missingAnchors = links.filter((link) => {
        const target = link.getAttribute('href')?.slice(1) ?? ''
        try { return !doc.getElementById(decodeURIComponent(target)) } catch { return true }
      }).length
      return {
        images: images.length,
        brokenImages: images.filter(image => !image.complete || image.naturalWidth < 1).length,
        missingAlt: images.filter(image => !image.hasAttribute('alt')).length,
        horizontalOverflow: Math.max(element.scrollWidth, doc.body?.scrollWidth ?? 0) > element.clientWidth + 2,
        missingTitle: !doc.title.trim(),
        missingDescription: !doc.querySelector('meta[name="description"]')?.getAttribute('content')?.trim(),
        missingLanguage: !element.getAttribute('lang')?.trim(),
        missingMain: !doc.querySelector('main,[role="main"]'),
        missingHeading: !doc.querySelector('h1'),
        unlabeledInputs: controls.filter(control => !control.labels?.length && !control.getAttribute('aria-label')
          && !control.getAttribute('aria-labelledby') && !['button','submit','reset'].includes(control.type)).length,
        missingAnchors,
      }
    })
    if (observed.brokenImages) issues.push('broken-images')
    if (observed.missingAlt) issues.push('missing-image-alt')
    if (observed.horizontalOverflow) issues.push('horizontal-overflow')
    if (observed.missingTitle || observed.missingDescription || observed.missingLanguage) issues.push('missing-document-metadata')
    if (observed.missingMain || observed.missingHeading) issues.push('missing-semantic-structure')
    if (observed.unlabeledInputs) issues.push('unlabeled-controls')
    if (observed.missingAnchors) issues.push('broken-internal-links')
    const screenshot = await page.screenshot({ animations: 'disabled', timeout: 3000 })
    await capture?.(width, screenshot)
    return { width, issues, images: observed.images, screenshotSha256: sha256(screenshot) }
  } catch {
    issues.push('browser-probe-failed')
    return { width, issues, images: 0 }
  } finally {
    await context.close()
  }
}

/** Actual offline browser checks of page geometry and assets; neither a visual
 * taste judgment nor proof that arbitrary custom business interactions work.
 * @param html - Candidate source with embedded images, identical to the client artifact.
 * @param capture - Optional caller-owned destination for actual screenshot bytes.
 * @returns Independent per-viewport layout evidence and screenshot hashes.
 */
export async function verifyWebsiteRuntime(html: string, capture?: ScreenshotCapture) {
  const browserPath = process.env.PHOENIX_WEB_QA_EXECUTABLE
  const probes: WebsiteProbe[] = []
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    // A fresh isolated browser prevents viewport tests from inheriting page
    // state or a closed browser context from the previous surface.
    const browser = await chromium.launch({
      headless: true, chromiumSandbox: true, args: ['--disable-gpu'],
      ...(browserPath ? { executablePath: browserPath } : {}),
    })
    try {
      probes.push(await probe(browser, html, width, height, capture))
    } catch {
      probes.push({ width, images: 0, issues: ['browser-unavailable'] })
    } finally {
      await browser.close()
    }
  }
  return { sourceSha256: sha256(html), browserLayoutVerified: probes.every(item => item.issues.length === 0),
    probes, visualQualityVerified: false as const }
}

async function main(): Promise<void> {
  const file = process.argv[2]
  const output = process.argv[3]
  if (!file || !output || !file.toLowerCase().endsWith('.html')) {
    throw new Error('Usage: tsx apps/web/website-runtime-qa.ts PAGE.html OUTPUT_DIRECTORY')
  }
  const html = await readFile(file, 'utf8')
  if (!html.trim() || Buffer.byteLength(html) > 16 * 1024 * 1024) throw new Error('Invalid website source size.')
  const directory = resolve(output)
  await mkdir(directory, { recursive: true })
  const receipt = await verifyWebsiteRuntime(html, async (width, bytes) => {
    await writeFile(join(directory, 'website-' + String(width) + '.png'), bytes)
  })
  await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2))
  console.log(JSON.stringify(receipt))
  if (!receipt.browserLayoutVerified) process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Website QA failed.')
    process.exitCode = 1
  })
}
