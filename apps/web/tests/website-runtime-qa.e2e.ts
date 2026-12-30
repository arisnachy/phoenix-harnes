import { describe, expect, it } from 'vitest'
import { verifyWebsiteRuntime } from '../website-runtime-qa.ts'

const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMncAAAAASUVORK5CYII='
const page = `<!doctype html><html lang="es"><head><title>Studio</title>
<meta name="description" content="Original portfolio example"><style>
body{margin:0;background:#11272c;color:#f5ead7;font:18px system-ui}
main{padding:32px;max-width:960px;margin:auto}.hero{display:grid;grid-template-columns:1fr 1fr;gap:20px}
img{width:100%;height:180px;object-fit:cover}a{color:#f5ead7}button{padding:12px}
@media(max-width:600px){.hero{grid-template-columns:1fr}main{padding:16px}}
</style></head><body><header><a href="#about">About</a></header><main><h1>Studio</h1>
<section class="hero"><p>Original art and design.</p><img alt="Sample image" src="${image}"></section>
<section id="about"><h2>About us</h2><label>Search <input type="search"></label><button>Details</button></section>
</main></body></html>`

describe('independent website browser qualification', () => {
  it('checks actual image loads, anchors, semantics and desktop/mobile dimensions inside the native sandbox', async () => {
    const receipt = await verifyWebsiteRuntime(page)
    expect(receipt.browserLayoutVerified, JSON.stringify(receipt)).toBe(true)
    expect(receipt.visualQualityVerified).toBe(false)
    expect(receipt.probes.map(probe => probe.width)).toEqual([1280, 390])
    expect(receipt.probes.every(probe => probe.images === 1 && probe.screenshotSha256?.length === 64)).toBe(true)
  }, 25000)

  it('detects broken images and mobile overflow instead of certifying a page', async () => {
    const broken = page.replace(image, 'missing.png').replace('.hero{display:grid;', '.hero{min-width:900px;display:grid;')
      .replace('</body>', '<script>throw new Error("synthetic script failure")</script></body>')
    const receipt = await verifyWebsiteRuntime(broken)
    expect(receipt.browserLayoutVerified).toBe(false)
    expect(receipt.probes.every(probe => probe.issues.includes('broken-images')), JSON.stringify(receipt)).toBe(true)
    expect(receipt.probes.find(probe => probe.width === 390)?.issues).toContain('horizontal-overflow')
    expect(receipt.probes.every(probe => probe.issues.includes('script-error'))).toBe(true)
  }, 25000)
})
