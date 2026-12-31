/** Small offline PDF exporter for ordinary text/notes. Scientific figures and
 * research manuscripts retain their dedicated professional publisher. */

const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792
const MARGIN = 54
const BODY_BOTTOM = 64
const MAX_PAGES = 50
const WINDOWS_1252_EXTRA: Readonly<Record<string, number>> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88,
  '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92,
  '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99,
  'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
}

function encodeLiteral(value: string): string {
  let out = ''
  for (const char of value.normalize('NFC')) {
    const code = char.codePointAt(0) ?? 0
    const byte = code >= 32 && code <= 126 || code >= 160 && code <= 255 ? code
      : Object.hasOwn(WINDOWS_1252_EXTRA, char) ? WINDOWS_1252_EXTRA[char] : undefined
    if (byte === undefined) throw new Error('The offline text PDF font cannot represent all requested characters. Use the multilingual professional publisher instead.')
    if (byte > 126) out += '\\' + byte.toString(8).padStart(3, '0')
    else out += (char === '(' || char === ')' || char === '\\' ? '\\' : '') + char
  }
  return out
}

interface Line { text: string; size: number; bold: boolean; gap: number }

/** Conservative wrap for built-in Helvetica; split long words too so they
 * cannot run over the page. */
function wrap(value: string, size: number): string[] {
  const max = Math.floor((PAGE_WIDTH - MARGIN * 2) / (size * 0.88))
  const rows: string[] = []
  let current = ''
  for (const word of value.split(/\s+/u)) {
    if (word.length > max) {
      if (current) { rows.push(current); current = '' }
      const chars = Array.from(word)
      while (chars.length > max) rows.push(chars.splice(0, max).join(''))
      current = chars.join('')
      continue
    }
    if (current && current.length + word.length + 1 > max) { rows.push(current); current = word }
    else current += (current ? ' ' : '') + word
  }
  if (current) rows.push(current)
  return rows.length ? rows : ['']
}

function lines(content: string): Line[] {
  const result: Line[] = []
  for (const raw of content.replace(/\r\n?/gu, '\n').split('\n')) {
    if (!raw.trim()) { result.push({ text: '', size: 11, bold: false, gap: 9 }); continue }
    const heading = /^(#{1,3})\s+(.+)$/u.exec(raw)
    const depth = heading?.[1]?.length
    const size = depth === 1 ? 22 : depth === 2 ? 16 : depth === 3 ? 13 : 11
    const text = (heading?.[2] ?? raw).replace(/\t/gu, ' ')
    for (const line of wrap(text, size)) result.push({ text: line, size, bold: depth !== undefined, gap: size + 5 })
  }
  return result
}

function draw(text: string, x: number, y: number, size: number, bold: boolean, color: string): string {
  return 'BT /' + (bold ? 'F2' : 'F1') + ' ' + String(size) + ' Tf ' + color + ' rg 1 0 0 1 ' + String(x) + ' ' + String(y) + ' Tm (' + encodeLiteral(text) + ') Tj ET\n'
}

/** Emit a real multipage text PDF with a deterministic xref and page footer.
 * @param content - Bounded text or Markdown.
 * @returns Actual PDF bytes.
 */
export function exportTextPdf(content: string): Buffer {
  if (!content.trim() || Buffer.byteLength(content, 'utf8') > 300_000) throw new Error('Invalid or oversized PDF text.')
  const pages: string[] = []
  let body = ''
  let y = PAGE_HEIGHT - MARGIN
  const startPage = (): void => { body = ''; y = PAGE_HEIGHT - MARGIN }
  const finishPage = (): void => {
    const footer = draw('Page ' + String(pages.length + 1), MARGIN, 34, 10, false, '0.35 0.38 0.42')
    pages.push(body + '0.80 0.84 0.87 RG ' + String(MARGIN) + ' 48 m ' + String(PAGE_WIDTH - MARGIN) + ' 48 l S\n' + footer)
    if (pages.length > MAX_PAGES) throw new Error('PDF exceeds the local page budget.')
    startPage()
  }
  for (const line of lines(content)) {
    if (y - line.gap < BODY_BOTTOM) finishPage()
    if (line.text) body += draw(line.text, MARGIN, y, line.size, line.bold, line.bold ? '0.14 0.26 0.37' : '0.12 0.15 0.19')
    y -= line.gap
  }
  if (body || pages.length === 0) finishPage()
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + String(pages.length) + ' /Kids [' + pages.map((_, i) => String(5 + i * 2) + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ]
  pages.forEach((contents, index) => {
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents '
      + String(6 + index * 2) + ' 0 R >>')
    objects.push('<< /Length ' + String(Buffer.byteLength(contents, 'ascii')) + ' >>\nstream\n' + contents + 'endstream')
  })
  let file = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(file, 'ascii'))
    file += String(i + 1) + ' 0 obj\n' + object + '\nendobj\n'
  })
  const xref = Buffer.byteLength(file, 'ascii')
  file += 'xref\n0 ' + String(offsets.length) + '\n0000000000 65535 f \n'
    + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
    + 'trailer\n<< /Size ' + String(offsets.length) + ' /Root 1 0 R >>\nstartxref\n' + String(xref) + '\n%%EOF\n'
  return Buffer.from(file, 'ascii')
}
