import { describe, expect, it } from 'vitest'
import { verifyWebsiteRuntime } from '../website-runtime-qa.ts'
import { execFile } from 'node:child_process'
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises'
import { dirname,join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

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

  it('verifies static agent readability and parseable structured data without claiming public discovery or form execution', async () => {
    const authored=page.replace('</head>', '<link rel="canonical" href="https://example.invalid/studio">'
      + '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","name":"Studio"}</script></head>')
      .replace('<label>Search <input type="search"></label><button>Details</button>',
        '<form toolname="search_portfolio" tooldescription="Search this portfolio"><label>Search <input type="search"></label>'
        + '<button type="button">Details</button></form>')
    const receipt=await verifyWebsiteRuntime(authored)
    expect(receipt.agentReadiness).toMatchObject({ available:true,localAgentReadable:true,staticIssues:[],
      structuredData:{ documents:1,parseable:1,schemaOrgCandidates:1,invalid:0 },canonical:'absolute-https',noindex:false,
      declaredForms:1,webMcpAnnotatedForms:1,publicDiscoveryVerified:false,actionsVerified:false })
  },25000)

  it('does not mistake a client-rendered page for a readable initial HTML document',async()=>{
    const authored='<!doctype html><html lang="es"><head><title>Studio</title><meta name="description" content="Fictional studio"></head>'
      + '<body><div id="app"></div><script>document.getElementById("app").innerHTML="<main><h1>Studio</h1><p>Real content</p></main>";</script></body></html>'
    const receipt=await verifyWebsiteRuntime(authored)
    expect(receipt.browserLayoutVerified).toBe(true)
    expect(receipt.agentReadiness).toMatchObject({ available:true,localAgentReadable:false,
      publicDiscoveryVerified:false,actionsVerified:false })
    expect(receipt.agentReadiness.staticIssues).toContain('missing-static-main')
    expect(receipt.agentReadiness.staticIssues).toContain('missing-static-heading')
  },25000)

  it('reports invalid metadata, an unlabelled link and noindex without changing authored privacy choices',async()=>{
    const authored=page.replace('</head>', '<meta name="robots" content="noindex,follow"><link rel="canonical" href="/unverified">'
      + '<script type="application/ld+json">{"invalid":}</script></head>').replace('<a href="#about">About</a>','<a href="#about"></a>')
    const receipt=await verifyWebsiteRuntime(authored)
    expect(receipt.agentReadiness).toMatchObject({ available:true, localAgentReadable:false,
      structuredData:{ documents:1,parseable:0,schemaOrgCandidates:0,invalid:1 },canonical:'invalid',noindex:true,
      publicDiscoveryVerified:false,actionsVerified:false })
    expect(receipt.agentReadiness.staticIssues).toContain('unlabelled-static-links')
  },25000)

  it('does not classify hidden main content or empty structured types as agent-ready',async()=>{
    const authored=page.replace('<main>','<main aria-hidden="true">')
      .replace('</head>','<script type="application/ld+json">{"@context":"https://schema.org","@type":""}</script></head>')
    const receipt=await verifyWebsiteRuntime(authored)
    expect(receipt.agentReadiness).toMatchObject({ available:true,localAgentReadable:false,
      structuredData:{ documents:1,parseable:1,schemaOrgCandidates:0,invalid:0 } })
    expect(receipt.agentReadiness.staticIssues).toContain('hidden-static-main')
  },25000)

  it('runs the same static audit through the standalone production QA CLI',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'phoenix-web-agent-cli-qa-'))
    try{
      const source=join(dir,'site.html'),out=join(dir,'receipt')
      await writeFile(source,page)
      const cli=fileURLToPath(new URL('../website-runtime-qa.ts',import.meta.url))
      await promisify(execFile)(process.execPath,['--import','tsx',cli,source,out],{ timeout:25_000,maxBuffer:1_048_576 })
      const receipt:unknown=JSON.parse(await readFile(join(out,'receipt.json'),'utf8'))
      expect(receipt).toMatchObject({ browserLayoutVerified:true,
        agentReadiness:{ available:true,localAgentReadable:true,publicDiscoveryVerified:false,actionsVerified:false } })
    }finally{
      if(resolve(dirname(dir))===resolve(tmpdir())&&dir.includes('phoenix-web-agent-cli-qa-'))await rm(dir,{ recursive:true,force:true })
    }
  },35000)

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
