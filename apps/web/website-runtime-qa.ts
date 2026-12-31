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
  agentReadiness?: WebsiteAgentReadiness
}

/** Static agent-readable evidence, not an indexability or backend execution claim. */
interface WebsiteAgentReadiness {
  available: boolean
  localAgentReadable: boolean
  staticIssues: string[]
  structuredData?: { documents:number;parseable:number;schemaOrgCandidates:number;invalid:number }
  canonical?: 'absent'|'absolute-https'|'absolute-http'|'invalid'
  noindex?: boolean
  declaredForms?: number
  webMcpAnnotatedForms?: number
  publicDiscoveryVerified: false
  actionsVerified: false
}

// This function runs inside the isolated offline browser. DOMParser does not
// execute the author's scripts, and the browser blocks all outbound requests.
function inspectStaticWebsite(html:string):WebsiteAgentReadiness{
  const doc=new DOMParser().parseFromString(html,'text/html'),staticIssues:string[]=[]
  if(!doc.title.trim())staticIssues.push('missing-static-title')
  if(!doc.querySelector('meta[name="description" i]')?.getAttribute('content')?.trim())staticIssues.push('missing-static-description')
  if(!doc.documentElement.getAttribute('lang')?.trim())staticIssues.push('missing-static-language')
  const main=doc.querySelector('main,[role="main"]')
  if(!main)staticIssues.push('missing-static-main')
  else if(main.closest('[hidden],[aria-hidden="true"],template'))staticIssues.push('hidden-static-main')
  else{
    const readable=main.cloneNode(true) as Element
    readable.querySelectorAll('script,style,template,[hidden],[aria-hidden="true"]').forEach((node)=>{node.remove()})
    if(!readable.textContent?.trim())staticIssues.push('empty-static-main')
  }
  if(![...doc.querySelectorAll('h1')].some(heading=>!heading.closest('[hidden],[aria-hidden="true"],template')))
    staticIssues.push('missing-static-heading')
  const links=[...doc.querySelectorAll<HTMLAnchorElement>('a[href]')]
  if(links.some((link)=>{
    if(link.closest('[hidden],[aria-hidden="true"],template'))return false
    const label=(link.getAttribute('aria-labelledby')??'').split(/\s+/u).some(id=>id&&doc.getElementById(id)?.textContent?.trim())
    const imageLabel=[...link.querySelectorAll('img[alt]')].some(img=>img.getAttribute('alt')?.trim())
    return !link.textContent?.trim()&&!link.getAttribute('aria-label')?.trim()&&!link.getAttribute('title')?.trim()&&!label&&!imageLabel
  }))staticIssues.push('unlabelled-static-links')
  const structured=[...doc.querySelectorAll('script[type="application/ld+json" i]')]
  let parseable=0,schemaOrgCandidates=0,invalid=0
  // Keep the evaluated function self-contained even under the standalone tsx
  // transpiler (named nested helpers otherwise reference its Node-only __name).
  for(const script of structured.slice(0,128)){
    try{
      const raw=script.textContent?.trim()??''
      if(!raw||raw.length>131_072){invalid+=1;continue}
      const parsed:unknown=JSON.parse(raw),entries:unknown[]=Array.isArray(parsed)?parsed:[parsed]
      if(!entries.length||entries.some(entry=>typeof entry!=='object'||entry===null||Array.isArray(entry))){invalid+=1;continue}
      parseable+=1
      let schemaCandidate=false
      for(const candidate of entries){
        const entry=candidate as Record<string,unknown>,context=entry['@context'],contexts:unknown[]=Array.isArray(context)?context:[context]
        const recognized=contexts.some((item)=>{
          const url=typeof item==='object'&&item!==null&&'@vocab' in item?item['@vocab']:item
          return typeof url==='string'&&/^https?:\/\/schema\.org\/?$/iu.test(url)
        })
        if(!recognized)continue
        const graph=entry['@graph'],nodes:unknown[]=[entry,...(Array.isArray(graph)?graph:[])]
        if(nodes.some((node)=>{
          if(typeof node!=='object'||node===null||!('@type' in node))return false
          const type=node['@type']
          return (typeof type==='string'&&type.trim().length>0)
            ||(Array.isArray(type)&&type.length>0&&type.every(item=>typeof item==='string'&&item.trim().length>0))
        })){schemaCandidate=true;break}
      }
      if(schemaCandidate)schemaOrgCandidates+=1
    }catch{invalid+=1}
  }
  invalid+=Math.max(0,structured.length-128)
  const canonicalLinks=[...doc.querySelectorAll('link[rel~="canonical" i]')]
  let canonical:NonNullable<WebsiteAgentReadiness['canonical']>=canonicalLinks.length===0?'absent':'invalid'
  if(canonicalLinks.length===1){
    try{
      const url=new URL(canonicalLinks[0]?.getAttribute('href')??'')
      if(url.hostname&&!url.username&&!url.password&&!url.hash){
        if(url.protocol==='https:')canonical='absolute-https'
        else if(url.protocol==='http:')canonical='absolute-http'
      }
    }catch{/* No base URL: do not invent the deployment origin. */}
  }
  const noindex=[...doc.querySelectorAll('meta[name]')].some((meta)=>{
    const name=meta.getAttribute('name')?.toLowerCase()
    return (name==='robots'||name==='googlebot')&&/\b(?:noindex|none)\b/iu.test(meta.getAttribute('content')??'')
  })
  const forms=[...doc.querySelectorAll('form')]
  const webMcpAnnotatedForms=forms.filter(form=>form.getAttribute('toolname')?.trim()&&form.getAttribute('tooldescription')?.trim()).length
  return { available:true,localAgentReadable:staticIssues.length===0,staticIssues,
    structuredData:{ documents:structured.length,parseable,schemaOrgCandidates,invalid },
    canonical,noindex,declaredForms:forms.length,webMcpAnnotatedForms,publicDiscoveryVerified:false,actionsVerified:false }
}

type ScreenshotCapture = (width: number, bytes: Buffer) => Promise<void>

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')
const escapedAttribute = (source: string): string => source.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;')
  .replace(/</gu, '&lt;').replace(/>/gu, '&gt;')

async function probe(
  browser: Browser, html: string, width: number, height: number, capture?: ScreenshotCapture, inspectStatic=false,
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
    let agentReadiness:WebsiteAgentReadiness|undefined
    if(inspectStatic)try{agentReadiness=await page.evaluate(inspectStaticWebsite,html)}catch(error:unknown){
      // Only categorize the diagnostic; never print authored input or stack/URL.
      const message=error instanceof Error?error.message:''
      const category=message.includes('__name is not defined')?'serialization-helper':/timeout/iu.test(message)?'timeout':'browser-runtime-error'
      agentReadiness={ available:false,localAgentReadable:false,staticIssues:['static-audit-'+category],
        publicDiscoveryVerified:false,actionsVerified:false }
    }
    const screenshot = await page.screenshot({ animations: 'disabled', timeout: 3000 })
    await capture?.(width, screenshot)
    return { width, issues, images: observed.images, screenshotSha256: sha256(screenshot),
      ...(agentReadiness===undefined?{}:{ agentReadiness }) }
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
 * @returns Layout, screenshot hashes and static agent evidence; not a public indexing or action guarantee.
 */
export async function verifyWebsiteRuntime(html: string, capture?: ScreenshotCapture) {
  const browserPath = process.env.PHOENIX_WEB_QA_EXECUTABLE
  const probes: WebsiteProbe[] = []
  let agentReadiness:WebsiteAgentReadiness|undefined
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    // A fresh isolated browser prevents viewport tests from inheriting page
    // state or a closed browser context from the previous surface.
    const browser = await chromium.launch({
      headless: true, chromiumSandbox: true, args: ['--disable-gpu'],
      ...(browserPath ? { executablePath: browserPath } : {}),
    })
    try {
      const { agentReadiness:readiness,...layout }=await probe(browser,html,width,height,capture,agentReadiness?.available!==true)
      probes.push(layout)
      if(readiness!==undefined)agentReadiness=readiness
    } catch {
      probes.push({ width, images: 0, issues: ['browser-unavailable'] })
    } finally {
      await browser.close()
    }
  }
  return { sourceSha256: sha256(html), browserLayoutVerified: probes.every(item => item.issues.length === 0),
    probes, visualQualityVerified: false as const,agentReadiness:agentReadiness??{
      available:false,localAgentReadable:false,staticIssues:['static-audit-unavailable'],
      publicDiscoveryVerified:false as const,actionsVerified:false as const,
    } }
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
