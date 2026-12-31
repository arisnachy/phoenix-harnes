import { html as htmlSpec, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'

const MAX_NODES = 100_000
const MAX_MARKUP_MARKERS = 20_000
const MAX_HTML_BYTES = 16 * 1024 * 1024
const MAX_JSON_LD = 128
const MAX_JSON_LD_LENGTH = 131_072

type Entry = { node: Tree.Element; hidden: boolean }
type StructuredData = { documents: number; parseable: number; schemaOrgCandidates: number; invalid: number }

/** Static markup evidence only. No script execution, network, indexing or action validation. */
export type WebsiteAgentReadiness = {
  available: boolean
  localAgentReadable: boolean
  staticIssues: string[]
  structuredData: StructuredData
  canonical: 'absent' | 'absolute-https' | 'absolute-http' | 'invalid'
  noindex: boolean
  declaredForms: number
  webMcpAnnotatedForms: number
}

const emptyData = (): StructuredData => ({ documents: 0, parseable: 0, schemaOrgCandidates: 0, invalid: 0 })
const unavailable = (issue: string): WebsiteAgentReadiness => ({
  available: false, localAgentReadable: false, staticIssues: [issue], structuredData: emptyData(),
  canonical: 'absent', noindex: false, declaredForms: 0, webMcpAnnotatedForms: 0,
})
const element = (node: Tree.Node): node is Tree.Element => 'tagName' in node
const children = (node: Tree.Node): readonly Tree.ChildNode[] => 'childNodes' in node ? node.childNodes : []
const attr = (node: Tree.Element, name: string) => node.attrs.find(item => item.name === name)?.value
const isHtml = (node: Tree.Element, name: string) => node.tagName === name && node.namespaceURI === htmlSpec.NS.HTML
const hidden = (node: Tree.Element) => attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden')?.toLowerCase() === 'true'
  || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/iu.test(attr(node, 'style') ?? '')
  || isHtml(node, 'template')
const opaque = (node: Tree.Element) => hidden(node) || ['script', 'style'].includes(node.tagName)

function rawText(node: Tree.Element): string {
  return children(node).filter((child): child is Tree.TextNode => child.nodeName === '#text').map(child => child.value).join('')
}

/** Compute descendant label evidence once; repeated aria-labelledby references stay linear. */
function collectVisibleLabels(entries: readonly Entry[]) {
  const cache = new Map<Tree.Element, { text: boolean; alt: boolean }>()
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const root = entries[i]?.node
    if (!root) continue
    let text = false, alt = false
    for (const child of children(root)) {
      if (element(child)) {
        if (opaque(child)) continue
        const nested = cache.get(child)
        text ||= nested?.text === true
        alt ||= nested?.alt === true || (isHtml(child, 'img') && !!attr(child, 'alt')?.trim())
      } else if (child.nodeName === '#text' && child.value.trim()) text = true
    }
    cache.set(root, { text, alt })
  }
  return (root: Tree.Element, allowImageAlt = false) => {
    const evidence = cache.get(root)
    return evidence?.text === true || (allowImageAlt && evidence?.alt === true)
  }
}
function schemaOrgCandidate(entries: readonly unknown[]): boolean {
  return entries.some((candidate) => {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
    const entry = candidate as Record<string, unknown>
    const context = entry['@context']
    const contexts: unknown[] = Array.isArray(context) ? context : [context]
    if (!contexts.some((item) => {
      const url = typeof item === 'object' && item !== null && '@vocab' in item ? item['@vocab'] : item
      return typeof url === 'string' && /^https?:\/\/schema\.org\/?$/iu.test(url)
    })) return false
    const graph = entry['@graph']
    const graphNodes: unknown[] = Array.isArray(graph) ? graph : []
    return [entry, ...graphNodes].some((node: unknown) => {
      if (typeof node !== 'object' || node === null || !('@type' in node)) return false
      const type = node['@type']
      return (typeof type === 'string' && type.trim().length > 0)
        || (Array.isArray(type) && type.length > 0 && type.every(item => typeof item === 'string' && item.trim().length > 0))
    })
  })
}

function structuredEvidence(scripts: readonly Tree.Element[]): StructuredData {
  const result = { ...emptyData(), documents: scripts.length }
  for (const script of scripts.slice(0, MAX_JSON_LD)) {
    const raw = rawText(script).trim()
    if (!raw || raw.length > MAX_JSON_LD_LENGTH) { result.invalid += 1; continue }
    try {
      const parsed: unknown = JSON.parse(raw)
      const entries: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
      if (!entries.length || entries.some(entry => typeof entry !== 'object' || entry === null || Array.isArray(entry))) {
        result.invalid += 1
        continue
      }
      result.parseable += 1
      if (schemaOrgCandidate(entries)) result.schemaOrgCandidates += 1
    } catch { result.invalid += 1 }
  }
  result.invalid += Math.max(0, scripts.length - MAX_JSON_LD)
  return result
}

function canonicalEvidence(links: readonly Tree.Element[]): WebsiteAgentReadiness['canonical'] {
  if (links.length === 0) return 'absent'
  const first = links[0]
  if (links.length !== 1 || !first) return 'invalid'
  try {
    const url = new URL(attr(first, 'href') ?? '')
    if (url.hostname && !url.username && !url.password && !url.hash) {
      if (url.protocol === 'https:') return 'absolute-https'
      if (url.protocol === 'http:') return 'absolute-http'
    }
  } catch { /* no invented base URL */ }
  return 'invalid'
}

/** Inspect bounded initial HTML, never evaluate authored JavaScript or CSS. */
export function inspectWebsiteAgentReadiness(html: string): WebsiteAgentReadiness {
  if (Buffer.byteLength(html) > MAX_HTML_BYTES) return unavailable('static-audit-size-limit')
  // Bound markup before parsing, including pathological deeply nested input.
  // This conservative CPU guard does not reject the actual preview.
  let markers = 0
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) {
    if (++markers > MAX_MARKUP_MARKERS) return unavailable('static-audit-markup-limit')
  }
  let document: Tree.Document
  try { document = parse(html, { scriptingEnabled: false }) }
  catch { return unavailable('static-audit-parse-error') }
  const entries: Entry[] = []
  const nodes: { node: Tree.Node; hidden: boolean }[] = [{ node: document, hidden: false }]
  let count = 0
  while (nodes.length > 0) {
    const current = nodes.pop()
    if (!current) break
    if (++count > MAX_NODES) return unavailable('static-audit-node-limit')
    const invisible = current.hidden || (element(current.node) && hidden(current.node))
    if (element(current.node)) entries.push({ node: current.node, hidden: invisible })
    const nested = children(current.node)
    for (let i = nested.length - 1; i >= 0; i -= 1) {
      const child = nested[i]
      if (child) nodes.push({ node: child, hidden: invisible })
    }
  }
  const visibleLabel = collectVisibleLabels(entries)
  const all = (name: string) => entries.filter(entry => isHtml(entry.node, name)).map(entry => entry.node)
  const issues: string[] = []
  if (!all('title').some(node => rawText(node).trim())) issues.push('missing-static-title')
  if (!all('meta').some(node => attr(node, 'name')?.toLowerCase() === 'description' && attr(node, 'content')?.trim()))
    issues.push('missing-static-description')
  if (!all('html').some(node => attr(node, 'lang')?.trim())) issues.push('missing-static-language')
  const main = entries.find(entry => isHtml(entry.node, 'main') || attr(entry.node, 'role') === 'main')
  if (!main) issues.push('missing-static-main')
  else if (main.hidden) issues.push('hidden-static-main')
  else if (!visibleLabel(main.node)) issues.push('empty-static-main')
  if (!entries.some(entry => isHtml(entry.node, 'h1') && !entry.hidden && visibleLabel(entry.node)))
    issues.push('missing-static-heading')
  const ids = new Map<string, Tree.Element>()
  for (const { node } of entries) {
    const id = attr(node, 'id')
    if (id && !ids.has(id)) ids.set(id, node)
  }
  if (entries.some(({ node, hidden: invisible }) => {
    if (invisible || !isHtml(node, 'a') || attr(node, 'href') === undefined) return false
    const labelled = (attr(node, 'aria-labelledby') ?? '').split(/\s+/u).some((id) => {
      const target = ids.get(id)
      return target !== undefined && visibleLabel(target)
    })
    return !visibleLabel(node, true) && !attr(node, 'aria-label')?.trim() && !attr(node, 'title')?.trim() && !labelled
  })) issues.push('unlabelled-static-links')
  const structuredData = structuredEvidence(all('script').filter(node => attr(node, 'type')?.toLowerCase() === 'application/ld+json'))
  const canonical = canonicalEvidence(all('link').filter(node => (attr(node, 'rel') ?? '').toLowerCase().split(/\s+/u).includes('canonical')))
  const noindex = all('meta').some((node) => {
    const name = attr(node, 'name')?.toLowerCase()
    return (name === 'robots' || name === 'googlebot') && /\b(?:noindex|none)\b/iu.test(attr(node, 'content') ?? '')
  })
  const forms = all('form')
  return { available: true, localAgentReadable: issues.length === 0, staticIssues: issues, structuredData,
    canonical, noindex, declaredForms: forms.length,
    webMcpAnnotatedForms: forms.filter(node => attr(node, 'toolname')?.trim() && attr(node, 'tooldescription')?.trim()).length,
  }
}
