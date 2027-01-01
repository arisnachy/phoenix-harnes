/** Deterministic, provider-independent editorial paragraph layout for a new native Google Doc. */
import { ToolArgsError } from '@phoenix-ai/dsh-tools'
import { readEditableDocsTab, type EditableDocsTab } from './office-edits.ts'

const THEMES = {
  executive: { titleFont: 'Arial', bodyFont: 'Arial', titleSize: 34, bodySize: 11, headingSize: 16,
    ink: '142D4E', accent: '087F83', muted: '486174', tint: 'E8F5F4', margin: 54 },
  editorial: { titleFont: 'Georgia', bodyFont: 'Georgia', titleSize: 38, bodySize: 11, headingSize: 17,
    ink: '263D2E', accent: 'A35C34', muted: '625A4E', tint: 'F5EBDF', margin: 64 },
  scientific: { titleFont: 'Georgia', bodyFont: 'Arial', titleSize: 29, bodySize: 11, headingSize: 14,
    ink: '233955', accent: '345DA7', muted: '4D6476', tint: 'EDF3FB', margin: 63 },
  creative: { titleFont: 'Arial', bodyFont: 'Arial', titleSize: 41, bodySize: 12, headingSize: 18,
    ink: '38245F', accent: '7553C9', muted: '62547E', tint: 'F2ECFF', margin: 48 },
} as const
type Theme = keyof typeof THEMES
type BlockRole = 'heading' | 'body' | 'callout' | 'caption'
type Role = BlockRole | 'title' | 'subtitle' | 'kicker'
type Row = Record<string, unknown>
const MAX_BLOCKS = 60
const MAX_TEXT = 8_000 // leave space for the complete external-write review
const BAD_CONTROL = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\p{Co}\p{Cs}]/u
const LIMITS: Record<Role, number> = { title: 160, subtitle: 220, kicker: 64, heading: 180, body: 2000, callout: 500, caption: 400 }

/** A validated composition plan; no arbitrary CSS, API requests, file paths or destinations. */
export type StyledDocsPlan = {
  title: string
  subtitle?: string
  kicker?: string
  theme: Theme
  blocks: readonly { role: BlockRole; text: string }[]
}

function record(value: unknown, names: readonly string[]): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !names.includes(key))) throw Error('Unexpected document fields.')
  return value as Row
}

function line(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value || value.length > max || BAD_CONTROL.test(value)) {
    throw Error('Each document block must be bounded, nonblank literal single-paragraph text.')
  }
  return value
}

/** Admit only the typed editorial model, keeping all user-provided content literal.
 * @param value - Untrusted model input.
 * @returns Bounded title, theme and semantic paragraph blocks.
 */
export function parseStyledDocsPlan(value: unknown): StyledDocsPlan {
  try {
    const input = record(value, ['title','subtitle','kicker','theme','blocks'])
    if (typeof input.theme !== 'string' || !Object.hasOwn(THEMES, input.theme)) throw Error('Unknown editorial theme.')
    if (!Array.isArray(input.blocks) || input.blocks.length < 1 || input.blocks.length > MAX_BLOCKS) throw Error('Invalid block count.')
    const blocks: StyledDocsPlan['blocks'] = (input.blocks as unknown[]).map((value) => {
      const block = record(value, ['role','text'])
      if (block.role !== 'heading' && block.role !== 'body' && block.role !== 'callout' && block.role !== 'caption') throw Error('Unknown block role.')
      return { role: block.role, text: line(block.text, LIMITS[block.role]) }
    })
    if (!blocks.some(block => block.role === 'body')) throw Error('A document needs body content.')
    const result: StyledDocsPlan = {
      title: line(input.title, LIMITS.title), theme: input.theme as Theme, blocks,
      ...(input.subtitle === undefined ? {} : { subtitle: line(input.subtitle, LIMITS.subtitle) }),
      ...(input.kicker === undefined ? {} : { kicker: line(input.kicker, LIMITS.kicker) }),
    }
    if (paragraphsOf(result).map(p => p.text).join('\n').length + 1 > MAX_TEXT) throw Error('Document exceeds text budget.')
    return result
  } catch {
    throw new ToolArgsError(['Provide one title, a supported editorial theme, optional kicker/subtitle, and 1–60 bounded heading/body/callout/caption blocks. No raw style or API operations.'])
  }
}

type Paragraph = { role: Role; text: string }
function paragraphsOf(plan: StyledDocsPlan): Paragraph[] {
  return [
    ...(plan.kicker === undefined ? [] : [{ role: 'kicker' as const, text: plan.kicker }]),
    { role: 'title', text: plan.title },
    ...(plan.subtitle === undefined ? [] : [{ role: 'subtitle' as const, text: plan.subtitle }]),
    ...plan.blocks,
  ]
}
type Dimension = { magnitude: number; unit: 'PT' }
type Color = { color: { rgbColor: { red: number; green: number; blue: number } } }
type Border = { color: Color; width: Dimension; padding: Dimension; dashStyle: 'SOLID' }
type Range = { tabId: string; startIndex: number; endIndex: number }
type ParagraphStyle = {
  namedStyleType: 'NORMAL_TEXT' | 'TITLE' | 'SUBTITLE' | 'HEADING_1'
  alignment: 'START'
  lineSpacing: number
  spaceAbove: Dimension
  spaceBelow: Dimension
  keepWithNext: boolean
  avoidWidowAndOrphan: boolean
  borderBottom?: Border
  borderLeft?: Border
  indentStart?: Dimension
  indentFirstLine?: Dimension
  indentEnd?: Dimension
  shading?: { backgroundColor: Color }
}
type TextStyle = { weightedFontFamily: { fontFamily: string }; fontSize: Dimension; foregroundColor: Color; bold: boolean; italic: boolean }
type DocsRequest =
  | { insertText: { location: { index: 1; tabId: string }; text: string } }
  | { updateDocumentStyle: {
    tabId: string
    documentStyle: { marginTop: Dimension; marginBottom: Dimension; marginLeft: Dimension; marginRight: Dimension }
    fields: string
  } }
  | { updateParagraphStyle: { range: Range; paragraphStyle: ParagraphStyle; fields: string } }
  | { updateTextStyle: { range: Range; textStyle: TextStyle; fields: string } }
const pt = (magnitude: number): Dimension => ({ magnitude, unit: 'PT' })
function color(hex: string): Color {
  const byte = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16) / 255
  return { color: { rgbColor: { red: byte(0), green: byte(2), blue: byte(4) } } }
}
function border(hex: string, width: number, padding: number): Border {
  return { color: color(hex), width: pt(width), padding: pt(padding), dashStyle: 'SOLID' }
}
function styles(role: Role, theme: typeof THEMES[Theme]): { paragraphStyle: ParagraphStyle; textStyle: TextStyle } {
  const size = role === 'title' ? theme.titleSize : role === 'heading' ? theme.headingSize : role === 'subtitle' ? 14
    : role === 'caption' ? 9 : role === 'kicker' ? 10 : theme.bodySize
  const emphasis = role === 'title' || role === 'heading' || role === 'kicker' || role === 'callout'
  const namedStyleType = role === 'title' ? 'TITLE' : role === 'subtitle' ? 'SUBTITLE' : role === 'heading' ? 'HEADING_1' : 'NORMAL_TEXT'
  const paragraphStyle: ParagraphStyle = {
    namedStyleType, alignment: 'START', lineSpacing: role === 'title' ? 105 : 128,
    spaceAbove: pt(role === 'heading' ? 18 : role === 'callout' ? 10 : 0),
    spaceBelow: pt(role === 'title' ? 16 : role === 'subtitle' ? 20 : role === 'heading' ? 6 : role === 'caption' ? 12 : 8),
    keepWithNext: role === 'title' || role === 'subtitle' || role === 'heading' || role === 'kicker',
    avoidWidowAndOrphan: true,
    ...(role === 'title' ? { borderBottom: border(theme.accent, 2, 8) } : {}),
    // Explicit first-line and continuation indents prevent the Android Docs
    // renderer from positioning the first line on top of the accent border.
    ...(role === 'callout' ? {
      shading: { backgroundColor: color(theme.tint) }, borderLeft: border(theme.accent, 3, 6),
      indentStart: pt(18), indentFirstLine: pt(18), indentEnd: pt(10),
    } : {}),
  }
  const textStyle: TextStyle = {
    weightedFontFamily: { fontFamily: role === 'title' || role === 'heading' ? theme.titleFont : theme.bodyFont },
    fontSize: pt(size),
    foregroundColor: color(role === 'kicker' || role === 'heading' ? theme.accent : role === 'subtitle' || role === 'caption' ? theme.muted : theme.ink),
    bold: emphasis, italic: role === 'caption',
  }
  return { paragraphStyle, textStyle }
}

/** Compile an exact semantic plan into one revision-bound native Docs batch.
 * @param plan - Previously admitted structured document plan.
 * @param blank - Verified empty single-tab document ID metadata, not a destination URL.
 * @returns Full expected text (including Google's terminal newline) and precise requests.
 */
export function buildStyledDocsRequests(plan: StyledDocsPlan, blank: { tabId: string; revision: string }): {
  text: string
  batch: { writeControl: { requiredRevisionId: string }; requests: DocsRequest[] }
} {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/u.test(blank.tabId) || !blank.revision.trim() || blank.revision.length > 500 || BAD_CONTROL.test(blank.revision)) throw Error('Invalid verified blank document metadata.')
  const { tabId, revision } = blank
  const theme = THEMES[plan.theme]
  const paragraphs = paragraphsOf(plan)
  const text = paragraphs.map(p => p.text).join('\n') + '\n'
  const margin = pt(theme.margin)
  const requests: DocsRequest[] = [
    { insertText: { location: { index: 1, tabId }, text: text.slice(0, -1) } },
    { updateDocumentStyle: { tabId, documentStyle: { marginTop: margin, marginBottom: margin, marginLeft: margin, marginRight: margin }, fields: 'marginTop,marginBottom,marginLeft,marginRight' } },
  ]
  let cursor = 1
  for (const paragraph of paragraphs) {
    // Docs coordinates use UTF-16 and exclude the next paragraph's first character.
    const range = { tabId, startIndex: cursor, endIndex: cursor + paragraph.text.length }
    const { paragraphStyle, textStyle } = styles(paragraph.role, theme)
    requests.push(
      { updateParagraphStyle: { range, paragraphStyle, fields: Object.keys(paragraphStyle).join(',') } },
      { updateTextStyle: { range, textStyle, fields: Object.keys(textStyle).join(',') } },
    )
    cursor = range.endIndex + 1
  }
  return { text, batch: { writeControl: { requiredRevisionId: revision }, requests } }
}

function plainRecord(value: unknown): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid native document metadata.')
  return value as Row
}
function singleTab(value: unknown): Row {
  const tabs = plainRecord(value).tabs
  if (!Array.isArray(tabs) || tabs.length !== 1) throw Error('Expected one native document tab.')
  const tab = plainRecord(tabs[0])
  if (tab.childTabs !== undefined && (!Array.isArray(tab.childTabs) || tab.childTabs.length !== 0)) throw Error('Unexpected child tabs.')
  return tab
}

/** Confirm the new document is a verified blank tab before any content write.
 * @param value - Native Docs response for our new document only.
 * @param documentId - Verified new private file ID.
 * @returns Verified empty tab identity and revision.
 */
export function readBlankStyledDoc(value: unknown, documentId: string): EditableDocsTab {
  const tabId = plainRecord(singleTab(value).tabProperties).tabId
  if (typeof tabId !== 'string') throw Error('Cannot identify the new tab.')
  const blank = readEditableDocsTab(value, documentId, tabId)
  if (blank.text !== '\n') throw Error('New document is not empty; no edit was sent.')
  return blank
}

function namedTextStyles(value: unknown): Map<string, Row> {
  const styles = plainRecord(value).styles
  if (!Array.isArray(styles) || styles.length < 1 || styles.length > 32) throw Error('Incomplete named style metadata.')
  const result = new Map<string, Row>()
  for (const item of styles) {
    const row = plainRecord(item)
    const name = row.namedStyleType
    if (typeof name !== 'string' || !name || result.has(name)) throw Error('Ambiguous named style metadata.')
    result.set(name, plainRecord(row.textStyle))
  }
  return result
}

function matchesTextStyle(value: unknown, expected: TextStyle, named: Row, normal: Row): boolean {
  const style = plainRecord(value)
  // Google omits redundant inline values when they match the paragraph's named
  // style. Resolve only fields actually present in this same document revision;
  // an explicit malformed inline property is never replaced by an inherited one.
  const effective = (key: string): unknown => Object.hasOwn(style, key) ? style[key]
    : Object.hasOwn(named, key) ? named[key] : normal[key]
  const fontFamily = plainRecord(effective('weightedFontFamily')).fontFamily
  const size = plainRecord(effective('fontSize'))
  const rgb = plainRecord(plainRecord(plainRecord(effective('foregroundColor')).color).rgbColor)
  const expectedRgb = expected.foregroundColor.color.rgbColor
  return fontFamily === expected.weightedFontFamily.fontFamily && size.unit === 'PT' && size.magnitude === expected.fontSize.magnitude
    && effective('bold') === expected.bold && effective('italic') === expected.italic
    && (['red','green','blue'] as const).every((key) => {
      const component = rgb[key] ?? 0
      return typeof component === 'number' && Math.abs(component - expectedRgb[key]) < 0.001
    })
}

function matchesDimension(value: unknown, expected: Dimension | undefined): boolean {
  const dimension = plainRecord(value)
  return expected !== undefined && dimension.unit === expected.unit
    && typeof dimension.magnitude === 'number' && Math.abs(dimension.magnitude - expected.magnitude) < 0.001
}

function verifyCalloutInsets(value: Row, expected: ParagraphStyle): void {
  if (!expected.shading) return
  const left = plainRecord(value.borderLeft)
  if (!matchesDimension(value.indentStart, expected.indentStart)
    || !matchesDimension(value.indentFirstLine, expected.indentFirstLine)
    || !matchesDimension(value.indentEnd, expected.indentEnd)
    || !matchesDimension(left.width, expected.borderLeft?.width)
    || !matchesDimension(left.padding, expected.borderLeft?.padding)) throw Error('Cannot verify callout insets.')
}
/** Verify exact new text, new revision, paragraph roles and explicit typography from a fresh read.
 * Visual review remains a separate step; this check does not certify page layout.
 * @param value - Independent native Docs response.
 * @param documentId - Exact newly created document.
 * @param blank - Reviewed empty tab/revision.
 * @param compiled - Exact previously dispatched layout batch.
 */
export function verifyStyledDocsReadback(value: unknown, documentId: string, blank: EditableDocsTab,
  compiled: ReturnType<typeof buildStyledDocsRequests>): void {
  const after = readEditableDocsTab(value, documentId, blank.tabId)
  if (after.revision === blank.revision || after.text !== compiled.text) throw Error('Cannot verify complete styled document text.')
  const tab = plainRecord(singleTab(value).documentTab)
  const content = plainRecord(tab.body).content
  const named = namedTextStyles(tab.namedStyles)
  const normal = named.get('NORMAL_TEXT')
  if (!normal) throw Error('Cannot verify normal text style.')
  const ps = compiled.batch.requests.flatMap(r => 'updateParagraphStyle' in r ? [r.updateParagraphStyle] : [])
  const ts = compiled.batch.requests.flatMap(r => 'updateTextStyle' in r ? [r.updateTextStyle] : [])
  if (!Array.isArray(content) || content.length !== ps.length + 1 || ps.length !== ts.length) throw Error('Cannot verify paragraph count.')
  for (let i = 0; i < ps.length; i++) {
    const p = plainRecord(plainRecord(content[i + 1]).paragraph)
    const expectedParagraph = ps[i]?.paragraphStyle, textStyle = ts[i]?.textStyle
    const actualParagraph = plainRecord(p.paragraphStyle)
    if (expectedParagraph === undefined || textStyle === undefined
      || (actualParagraph.namedStyleType ?? 'NORMAL_TEXT') !== expectedParagraph.namedStyleType) throw Error('Cannot verify native paragraph style.')
    const expected = expectedParagraph.namedStyleType
    verifyCalloutInsets(actualParagraph, expectedParagraph)
    const paragraphStyle = named.get(expected)
    if (!paragraphStyle) throw Error('Cannot verify inherited paragraph typography.')
    if (!Array.isArray(p.elements)) throw Error('Cannot verify styled text runs.')
    const runs = (p.elements as unknown[]).map(item => plainRecord(plainRecord(item).textRun))
      .filter(run => typeof run.content === 'string' && run.content.replace(/\n/gu, '') !== '')
    if (!runs.length || runs.some(run => !matchesTextStyle(run.textStyle, textStyle, paragraphStyle, normal))) throw Error('Cannot verify explicit typography or color.')
  }
}
