/** Bounded, read-only projections for native Google Workspace authoring formats. */
import { ToolArgsError, type JsonValue } from '@phoenix-ai/dsh-tools'

type GoogleFormat = 'document' | 'spreadsheets' | 'presentation'
type Row = Record<string, unknown>
type Projection = { data: JsonValue; truncated: boolean }
const FILE_ID = /^[A-Za-z0-9_-]{8,128}$/u
const PAGE_ID = /^[A-Za-z0-9_:-]{1,128}$/u
const MAX_TEXT = 48_000
const MAX_TABS = 64
const MAX_ROWS = 500
const MAX_COLUMNS = 50
const MAX_CELLS = 2_000

function record(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
function verified(value: unknown, key: string, id: string): Row {
  const obj = record(value)
  if (!obj || obj[key] !== id) throw Error('Google response identity did not match the requested resource.')
  return obj
}
function boundedString(value: unknown, max = 500): string {
  if (typeof value !== 'string' || value.length > max) throw Error('Invalid or oversized Google response field.')
  return value
}

/** Admit a bare resource ID or a narrowly recognized Google sharing URL, not an arbitrary network destination.
 * @param value - User-supplied ID or canonical Google sharing URL.
 * @param format - The expected Google document family.
 * @returns Exact resource ID for the authorized broker path.
 */
export function workspaceFileId(value: string, format: GoogleFormat): string {
  const input = value.trim()
  if (FILE_ID.test(input)) return input
  const match = new RegExp(
    '^https://docs\\.google\\.com/' + format + '/d/([A-Za-z0-9_-]{8,128})'
    + '(?:/(?:edit|view|preview))?/?(?:\\?usp=[a-z_]{1,24})?$', 'u',
  ).exec(input)
  if (!match?.[1]) throw new ToolArgsError(['Supply an exact Google file ID or its canonical Google sharing URL.'])
  return match[1]
}

/** Slide page IDs are scoped to an explicitly chosen presentation.
 * @param value - Exact candidate slide page ID.
 * @returns Validated page identifier.
 */
export function workspacePageId(value: string): string {
  if (!PAGE_ID.test(value)) throw new ToolArgsError(['Supply the exact slide page ID from google_slides_metadata.'])
  return value
}

/** Fixed-depth field mask for tab metadata and optional body text; leaf children expose identities only.
 * @param metadataOnly - Whether to exclude all tab body content.
 * @returns Fixed Google Docs field mask.
 */
export function documentFields(metadataOnly: boolean): string {
  const meta = 'tabProperties(tabId,title)'
  const fields = (depth: number): string => meta + (metadataOnly ? '' : ',documentTab(body(content))')
    + ',childTabs(' + (depth > 0 ? fields(depth - 1) : meta) + ')'
  return 'documentId,title,tabs(' + fields(3) + ')'
}
/** Fixed spreadsheet metadata mask; excludes cell values. */
export const SHEETS_FIELDS = 'spreadsheetId,properties(title,locale),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))'
/** Fixed presentation metadata mask; excludes slide and speaker-note content. */
export const SLIDES_FIELDS = 'presentationId,title,slides(objectId)'

/** Fixed-depth field mask projects shape and table text, never notes or image URLs.
 * @returns Fixed Google Slides single-page field mask.
 */
export function slideFields(): string {
  const text = 'text(textElements(textRun(content)))'
  const element = (depth: number): string => 'objectId,shape(' + text + '),table(tableRows(tableCells(' + text + ')))'
    + ',elementGroup(children(' + (depth > 0 ? element(depth - 1) : 'objectId') + '))'
  return 'objectId,pageElements(' + element(3) + ')'
}

class Budget {
  remaining: number
  nodes = 8000
  partial = false
  truncated = false
  constructor(max: number) {
    this.remaining = max
  }
  visit(): boolean {
    if (--this.nodes >= 0 && this.remaining > 0) return true
    this.partial = true
    this.truncated = true
    return false
  }
  text(value: string): string {
    const result = value.slice(0, this.remaining)
    this.remaining -= result.length
    if (result.length < value.length) {
      this.partial = true
      this.truncated = true
    }
    return result
  }
}
function textBudget(maxChars: number | undefined): Budget {
  if (maxChars === undefined) return new Budget(24_000)
  if (!Number.isSafeInteger(maxChars) || maxChars < 1000 || maxChars > MAX_TEXT) {
    throw new ToolArgsError(['max_chars must be an integer from 1000 to 48000.'])
  }
  return new Budget(maxChars)
}
function docBody(content: unknown, budget: Budget, depth = 0): string {
  if (!Array.isArray(content) || depth > 6) {
    budget.partial = true
    return ''
  }
  const parts: string[] = []
  for (const value of content) {
    if (!budget.visit()) break
    const node = record(value)
    const paragraph = record(node?.paragraph)
    const table = record(node?.table)
    if (paragraph) {
      for (const element of list(paragraph.elements)) {
        if (!budget.visit()) break
        const run = record(record(element)?.textRun)
        if (typeof run?.content === 'string') parts.push(budget.text(run.content))
        else budget.partial = true
      }
    } else if (table) {
      for (const row of list(table.tableRows)) {
        if (!budget.visit()) break
        let first = true
        for (const cell of list(record(row)?.tableCells)) {
          if (!budget.visit()) break
          if (!first) parts.push(budget.text('\t'))
          parts.push(docBody(record(cell)?.content, budget, depth + 1).trimEnd())
          first = false
        }
        parts.push(budget.text('\n'))
      }
    } else if (!node?.sectionBreak) budget.partial = true
  }
  return parts.join('')
}

/** Project only the requested document's tabs and literal text. Partial structures are explicitly marked.
 * @param value - Untrusted Google response JSON.
 * @param documentId - Exact expected document identity.
 * @param metadataOnly - Whether to project tab metadata without body text.
 * @param maxChars - Bounded literal text budget.
 * @returns Verified document projection with explicit partial status.
 */
export function projectDocument(value: unknown, documentId: string, metadataOnly: boolean, maxChars?: number): Projection {
  const obj = verified(value, 'documentId', documentId)
  if (!Array.isArray(obj.tabs) || obj.tabs.length === 0) throw Error('Google Docs did not return the requested tab structure.')
  const title = boundedString(obj.title)
  const budget = textBudget(maxChars)
  const tabs: JsonValue[] = []
  const seen = new Set<string>()
  function visit(values: unknown[], parentId: string | null, depth: number): void {
    for (const value of values) {
      if (tabs.length >= MAX_TABS || !budget.visit() || depth > 4) {
        budget.partial = true
        budget.truncated = true
        return
      }
      const tab = record(value)
      const props = record(tab?.tabProperties)
      const id = boundedString(props?.tabId, 128)
      if (!id || seen.has(id)) throw Error('Invalid or duplicate Google document tab identity.')
      seen.add(id)
      const row: Record<string, JsonValue> = { id, title: boundedString(props?.title), parentId }
      if (!metadataOnly) {
        const body = record(record(tab?.documentTab)?.body)
        if (body) row.text = docBody(body.content, budget)
        else {
          row.text = ''
          row.metadataOnly = true
          budget.partial = true
        }
      }
      tabs.push(row)
      // The field mask exposes only identities at the deepest level.
      if (depth === 4) {
        budget.partial = true
        budget.truncated = true
      } else visit(list(tab?.childTabs), id, depth + 1)
    }
  }
  visit(obj.tabs, null, 0)
  return { data: { documentId, title, metadataOnly, tabs, partial: budget.partial, source: 'untrusted' }, truncated: budget.truncated }
}

/** Project sheet titles and grid limits, excluding cell data.
 * @param value - Untrusted spreadsheet metadata JSON.
 * @param spreadsheetId - Exact expected spreadsheet identity.
 * @returns Verified bounded sheet metadata.
 */
export function projectSheetsMetadata(value: unknown, spreadsheetId: string): Projection {
  const obj = verified(value, 'spreadsheetId', spreadsheetId)
  const properties = record(obj.properties)
  if (!Array.isArray(obj.sheets)) throw Error('Invalid spreadsheet metadata.')
  const sheets: JsonValue[] = []
  const ids = new Set<number>()
  for (const value of obj.sheets.slice(0, 128)) {
    const p = record(record(value)?.properties)
    const id = p?.sheetId
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || ids.has(id)) throw Error('Invalid sheet identity.')
    ids.add(id)
    const grid = record(p?.gridProperties)
    const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null
    sheets.push({ id, title: boundedString(p?.title), rowCount: count(grid?.rowCount), columnCount: count(grid?.columnCount) })
  }
  const truncated = obj.sheets.length > sheets.length
  return { data: { spreadsheetId, title: boundedString(properties?.title), sheets, partial: truncated, source: 'untrusted' }, truncated }
}

interface SheetRange {
  raw: string
  sheet: string
  firstRow: number
  lastRow: number
  firstColumn: number
  lastColumn: number
}
function columnIndex(text: string): number {
  return text.toUpperCase().split('').reduce((total, char) => total * 26 + char.charCodeAt(0) - 64, 0)
}
/** Explicit sheet and bounded A1 cell rectangle only. No named ranges, entire rows or entire columns.
 * @param input - Exact sheet-qualified A1 request.
 * @returns Validated and bounded A1 rectangle.
 */
export function sheetRange(input: string): SheetRange {
  const range = input.trim()
  // Quoted titles may contain spaces and doubled apostrophes, but never path separators or controls.
  const match = /^(?:'((?:[^'\\/\p{Cc}]|'')+)'|([\p{L}\p{N}_-]+))!([a-z]{1,3})([1-9]\d{0,6})(?::([a-z]{1,3})([1-9]\d{0,6}))?$/iu.exec(range)
  if (!match) throw new ToolArgsError(['Provide an exact range such as Ventas!A1:B20 or \'Sales 2026\'!A1:D4.'])
  const sheet = (match[1] ?? match[2] ?? '').replaceAll("''", "'")
  const firstRow = Number(match[4]), lastRow = Number(match[6] ?? match[4])
  const firstColumn = columnIndex(match[3] ?? ''), lastColumn = columnIndex(match[5] ?? match[3] ?? '')
  const rows = lastRow - firstRow + 1, columns = lastColumn - firstColumn + 1
  if (sheet.length < 1 || sheet.length > 100 || rows < 1 || columns < 1
    || rows > MAX_ROWS || columns > MAX_COLUMNS || rows * columns > MAX_CELLS) {
    throw new ToolArgsError(['Use a range of at most 500 rows, 50 columns and 2000 cells.'])
  }
  return { raw: range, sheet, firstRow, lastRow, firstColumn, lastColumn }
}
/** Encode an A1 string in one fixed Google API path segment.
 * @param range - Previously validated A1 rectangle.
 * @returns Safely encoded path segment.
 */
export function encodeRange(range: SheetRange): string {
  return encodeURIComponent(range.raw).replace(/[!'()*]/gu, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
}
/** Allowed Google Sheets cell rendering options; formulas remain literal text. */
export const VALUE_RENDER = ['FORMATTED_VALUE', 'UNFORMATTED_VALUE', 'FORMULA'] as const

/** Verify the response matches the exact range, retaining literal typed cells.
 * @param value - Untrusted Google Sheets values JSON.
 * @param requested - Exact requested A1 rectangle.
 * @param valueRender - Authorized response rendering option.
 * @returns Verified literal bounded range values.
 */
export function projectSheetRange(value: unknown, requested: SheetRange, valueRender: string): Projection {
  const obj = record(value)
  if (!obj) throw Error('Invalid Google Sheets range response.')
  const actual = sheetRange(boundedString(obj.range, 400))
  if (actual.sheet !== requested.sheet || actual.firstRow !== requested.firstRow || actual.lastRow !== requested.lastRow
    || actual.firstColumn !== requested.firstColumn || actual.lastColumn !== requested.lastColumn
    || (obj.majorDimension !== undefined && obj.majorDimension !== 'ROWS')) {
    throw Error('Google Sheets returned a different range or dimension.')
  }
  const values = obj.values === undefined ? [] : obj.values
  const rowCount = requested.lastRow - requested.firstRow + 1
  const colCount = requested.lastColumn - requested.firstColumn + 1
  if (!Array.isArray(values) || values.length > rowCount) throw Error('Google Sheets returned too many rows.')
  let chars = 0
  const result: JsonValue[][] = []
  for (const row of values) {
    if (!Array.isArray(row) || row.length > colCount) throw Error('Google Sheets returned too many columns.')
    const cells: JsonValue[] = []
    const rowValues: unknown[] = row
    for (const cell of rowValues) {
      if (cell !== null && typeof cell !== 'string' && typeof cell !== 'number' && typeof cell !== 'boolean')
        throw Error('Invalid Google Sheets cell type.')
      if (typeof cell === 'number' && !Number.isFinite(cell)) throw Error('Invalid Google Sheets number.')
      chars += typeof cell === 'string' ? cell.length : 24
      if (chars > MAX_TEXT) throw Error('Google Sheets range text is too large; request a smaller range.')
      cells.push(cell)
    }
    result.push(cells)
  }
  return { data: { range: actual.raw, valueRender, values: result, majorDimension: 'ROWS', source: 'untrusted' }, truncated: false }
}

/** List slide identities without loading slide or speaker-note contents.
 * @param value - Untrusted presentation metadata JSON.
 * @param presentationId - Exact expected presentation identity.
 * @returns Verified ordered page identities.
 */
export function projectSlidesMetadata(value: unknown, presentationId: string): Projection {
  const obj = verified(value, 'presentationId', presentationId)
  const pages = obj.slides === undefined ? [] : obj.slides
  if (!Array.isArray(pages)) throw Error('Invalid Google Slides metadata.')
  const ids = new Set<string>()
  const slides = pages.slice(0, 250).map((slide, i) => {
    const id = workspacePageId(boundedString(record(slide)?.objectId, 128))
    if (ids.has(id)) throw Error('Duplicate Google Slides page identity.')
    ids.add(id)
    return { index: i + 1, id }
  })
  const truncated = pages.length > slides.length
  return { data: { presentationId, title: boundedString(obj.title), slides, partial: truncated, source: 'untrusted' }, truncated }
}
function slideText(text: unknown, budget: Budget): string {
  const parts: string[] = []
  for (const elem of list(record(text)?.textElements)) {
    if (!budget.visit()) break
    const run = record(record(elem)?.textRun)
    if (typeof run?.content === 'string') parts.push(budget.text(run.content))
  }
  return parts.join('')
}

/** Read visible literal text and table text from one exact slide; do not export image or speaker-note data.
 * @param value - Untrusted single-page Google Slides JSON.
 * @param pageId - Exact expected slide identity.
 * @param maxChars - Bounded literal text budget.
 * @returns Verified text and table projection with omission markers.
 */
export function projectSlidePage(value: unknown, pageId: string, maxChars?: number): Projection {
  const obj = verified(value, 'objectId', pageId)
  const budget = textBudget(maxChars)
  const elements: JsonValue[] = []
  let nonTextCount = 0
  function visit(items: unknown[], depth: number): void {
    for (const item of items) {
      if (!budget.visit() || elements.length >= 256 || depth > 4) {
        budget.partial = true
        budget.truncated = true
        return
      }
      const element = record(item)
      const shape = record(element?.shape), table = record(element?.table), group = record(element?.elementGroup)
      if (shape) {
        if (shape.text !== undefined) elements.push({ kind: 'shape', text: slideText(shape.text, budget) })
        else nonTextCount++
      } else if (table) {
        const rows: JsonValue[][] = []
        for (const row of list(table.tableRows)) {
          if (!budget.visit()) break
          const cells: JsonValue[] = []
          for (const cell of list(record(row)?.tableCells)) {
            if (!budget.visit()) break
            cells.push(slideText(record(cell)?.text, budget))
          }
          rows.push(cells)
        }
        elements.push({ kind: 'table', rows })
      } else if (group) visit(list(group.children), depth + 1)
      else nonTextCount++
    }
  }
  if (obj.pageElements !== undefined && !Array.isArray(obj.pageElements)) throw Error('Invalid Google Slides page elements.')
  visit(list(obj.pageElements), 0)
  return { data: { pageId, elements, nonTextCount, partial: budget.partial || nonTextCount > 0, source: 'untrusted' },
    truncated: budget.truncated }
}
