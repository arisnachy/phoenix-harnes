/** Read-only Open XML projection: never open Office macros, links or embedded objects. */
import { unzipSync } from 'fflate'

const XML_PART_LIMIT = 4 * 1024 * 1024
const XML_TOTAL_LIMIT = 12 * 1024 * 1024
const PART_LIMIT = 256
const PREFIX = '(?:[A-Za-z_][\\w.-]*:)?'

type Kind = 'docx' | 'xlsx' | 'pptx'
interface XmlPart { attrs: string; body: string }

/** Decode only bounded XML character references, not DTDs or executable content.
 * @param value - XML text.
 * @returns Decoded plain text.
 */
function decode(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/giu, (full: string, entity: string) => {
    switch (entity.toLowerCase()) {
      case 'amp': return '&'
      case 'lt': return '<'
      case 'gt': return '>'
      case 'quot': return '"'
      case 'apos': return "'"
    }
    const code = entity.toLowerCase().startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : full
  })
}

/** Read one exact quoted attribute from an OOXML element.
 * @param attrs - Start-tag attributes.
 * @param name - Exact attribute name.
 * @returns Decoded value, if present.
 */
function attribute(attrs: string, name: string): string | undefined {
  for (const match of attrs.matchAll(/(?:^|\s)([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    if (match[1] === name) return decode(match[2] ?? match[3] ?? '')
  }
  return undefined
}

/** Match a bounded OOXML element by its local name, without treating arbitrary
 * XML or DTDs as executable. The same parser handles canonical and prefixed tags. */
function elements(xml: string, name: string): XmlPart[] {
  const pattern = new RegExp('<' + PREFIX + name + '\\b([^>]*?)(?<!/)>([\\s\\S]*?)<\\/' + PREFIX + name + '\\s*>', 'gu')
  return [...xml.matchAll(pattern)].map(match => ({ attrs: match[1] ?? '', body: match[2] ?? '' }))
}

/** Locate start tags by the bounded local element name.
 * @param xml - XML text already bounded by the archive reader.
 * @param name - Element local name.
 * @returns Matching attribute strings.
 */
function startTags(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp('<' + PREFIX + name + '\\b([^>]*)>', 'gu'))].map(match => match[1] ?? '')
}

function textRuns(xml: string): string {
  return elements(xml, 't').map(part => decode(part.body.replace(/<[^>]*>/gu, ''))).join('')
}

function simpleValue(xml: string, tag: string): string | undefined {
  const part = elements(xml, tag)[0]
  if (part === undefined) return undefined
  const value = decode(part.body.replace(/<[^>]*>/gu, '').trim())
  return value === '' ? undefined : value
}

function kindFor(name: string | undefined, mediaType: string): Kind | undefined {
  const n = (name ?? '').toLowerCase()
  const mime = mediaType.toLowerCase()
  if (n.endsWith('.docx') || mime.includes('wordprocessingml')) return 'docx'
  if (n.endsWith('.xlsx') || mime.includes('spreadsheetml')) return 'xlsx'
  if (n.endsWith('.pptx') || mime.includes('presentationml')) return 'pptx'
  return undefined
}

function allowed(path: string, kind: Kind): boolean {
  if (kind === 'docx') return path === 'word/document.xml'
  if (kind === 'xlsx') return path === 'xl/sharedStrings.xml' || path === 'xl/workbook.xml'
    || path === 'xl/_rels/workbook.xml.rels' || /^xl\/worksheets\/sheet\d+\.xml$/u.test(path)
  return path === 'ppt/presentation.xml' || path === 'ppt/_rels/presentation.xml.rels' || /^ppt\/slides\/slide\d+\.xml$/u.test(path)
}

function numbered(paths: string[]): string[] {
  return paths.sort((a, b) => Number(/(\d+)\.xml$/u.exec(a)?.[1]) - Number(/(\d+)\.xml$/u.exec(b)?.[1]) || a.localeCompare(b))
}

function relationships(xml: string, base: 'xl' | 'ppt', kind: 'xlsx' | 'pptx'): Map<string, string> {
  const result = new Map<string, string>()
  for (const attrs of startTags(xml, 'Relationship')) {
    const id = attribute(attrs, 'Id')
    const target = attribute(attrs, 'Target')
    if (!id || !target || attribute(attrs, 'TargetMode')?.toLowerCase() === 'external') continue
    const full = target.startsWith('/') ? target.slice(1) : base + '/' + target
    if (allowed(full, kind) && (kind === 'xlsx' ? full.startsWith('xl/worksheets/') : full.startsWith('ppt/slides/'))) result.set(id, full)
  }
  return result
}

function word(xml: string): string {
  const out: string[] = []
  const block = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl\s*>|<w:p\b[^>]*>[\s\S]*?<\/w:p\s*>/gu
  for (const item of xml.matchAll(block)) {
    const source = item[0]
    if (source.startsWith('<w:tbl')) {
      for (const row of elements(source, 'tr')) {
        const columns = elements(row.body, 'tc').map(cell => elements(cell.body, 'p').map(p => textRuns(p.body)).filter(Boolean).join(' / ')
          || textRuns(cell.body))
        if (columns.length) out.push('| ' + columns.map(value => value.replace(/\|/gu, '\\|')).join(' | ') + ' |')
      }
    } else {
      const value = textRuns(source)
      if (!value) continue
      const heading = /Heading([1-6])/u.exec(attribute(startTags(source, 'pStyle')[0] ?? '', 'w:val') ?? '')?.[1]
      out.push((heading ? '#'.repeat(Number(heading)) + ' ' : '') + value)
    }
  }
  return out.length ? out.join('\n') : textRuns(xml)
}

function column(index: number): string {
  let result = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result
  return result
}

function sheet(xml: string, shared: readonly string[]): { text: string; truncated: boolean } {
  const rows = elements(xml, 'row')
  let partial = false
  const lines = rows.map((row, rowIndex) => {
    const fallbackRow = attribute(row.attrs, 'r') ?? String(rowIndex + 1)
    return elements(row.body, 'c').flatMap((cell, index) => {
      const address = attribute(cell.attrs, 'r') ?? column(index) + fallbackRow
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/u.test(address)) { partial = true; return [] }
      const type = attribute(cell.attrs, 't')
      let value = simpleValue(cell.body, 'v')
      const formula = simpleValue(cell.body, 'f')
      if (type === 's' && value !== undefined) {
        const chosen = /^\d+$/u.test(value) ? shared[Number(value)] : undefined
        if (chosen === undefined) { partial = true; value = '[shared string unavailable]' } else value = chosen
      } else if (type === 'inlineStr') {
        value = textRuns(elements(cell.body, 'is')[0]?.body ?? cell.body)
      } else if (type === 'b') {
        value = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : undefined
      }
      if (formula !== undefined) return [address + ': =' + formula + (value === undefined
        ? ' [no cached result]' : ' [cached: ' + value + '; not recalculated]')]
      return value === undefined ? [] : [address + ': ' + value]
    }).join(' | ')
  }).filter(Boolean)
  return { text: lines.join('\n'), truncated: partial }
}

/** Extract only bounded text-bearing Office parts. The ZIP filter runs before
 * decompression; skip all media, macro projects, embedded files and other parts.
 * @param data - Untrusted Office package bytes.
 * @param name - Optional original display filename.
 * @param mediaType - Attachment media type.
 * @returns Bounded readable projection, or undefined for unsupported input.
 */
export function projectOfficeText(
  data: Uint8Array, name: string | undefined, mediaType: string,
): { text: string; truncated: boolean } | undefined {
  const kind = kindFor(name, mediaType)
  if (kind === undefined) return undefined
  let total = 0
  let count = 0
  let limited = false
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(data, { filter: (file) => {
      if (!allowed(file.name, kind)) return false
      if (count >= PART_LIMIT || file.originalSize > XML_PART_LIMIT || total + file.originalSize > XML_TOTAL_LIMIT) {
        limited = true
        return false
      }
      total += file.originalSize
      count++
      return true
    } })
  } catch {
    return undefined
  }
  const parts = new Map<string, string>()
  for (const [path, bytes] of Object.entries(entries)) {
    if (bytes.length > XML_PART_LIMIT) return undefined
    const xml = new TextDecoder().decode(bytes)
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(xml)) return undefined
    parts.set(path, xml)
  }
  if (kind === 'docx') {
    const text = word(parts.get('word/document.xml') ?? '')
    return text ? { text, truncated: limited } : undefined
  }
  if (kind === 'pptx') {
    const rels = relationships(parts.get('ppt/_rels/presentation.xml.rels') ?? '', 'ppt', 'pptx')
    const ordered = startTags(parts.get('ppt/presentation.xml') ?? '', 'sldId')
    const paths = ordered.length ? ordered.map(attrs => rels.get(attribute(attrs, 'r:id') ?? ''))
      : numbered([...parts.keys()].filter(path => /^ppt\/slides\/slide\d+\.xml$/u.test(path)))
    const slides = paths.flatMap((path, i) => {
      const xml = path === undefined ? undefined : parts.get(path)
      if (xml === undefined) { limited = true; return [] }
      const value = elements(xml, 'p').map(p => textRuns(p.body)).filter(Boolean).join('\n') || textRuns(xml)
      return value ? ['Slide ' + String(i + 1) + '\n' + value] : []
    })
    return slides.length ? { text: slides.join('\n\n'), truncated: limited } : undefined
  }
  const shared = elements(parts.get('xl/sharedStrings.xml') ?? '', 'si').map(item => textRuns(item.body))
  const rels = relationships(parts.get('xl/_rels/workbook.xml.rels') ?? '', 'xl', 'xlsx')
  const ordered = startTags(parts.get('xl/workbook.xml') ?? '', 'sheet')
  const sheets = ordered.length ? ordered.map((attrs, i) => ({
    name: attribute(attrs, 'name') ?? 'Sheet ' + String(i + 1),
    path: rels.get(attribute(attrs, 'r:id') ?? ''),
  })) : numbered([...parts.keys()].filter(path => /^xl\/worksheets\/sheet\d+\.xml$/u.test(path)))
    .map((path, i) => ({ name: 'Sheet ' + String(i + 1), path }))
  const result = sheets.flatMap((entry) => {
    const xml = entry.path === undefined ? undefined : parts.get(entry.path)
    if (xml === undefined) { limited = true; return [] }
    const parsed = sheet(xml, shared)
    limited ||= parsed.truncated
    return parsed.text ? [entry.name + '\n' + parsed.text] : []
  })
  return result.length ? { text: result.join('\n\n'), truncated: limited } : undefined
}

export { attribute as officeXmlAttribute, startTags as officeXmlStartTags, decode as decodeOfficeXml }
