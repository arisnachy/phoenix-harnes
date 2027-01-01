/** Strict copy-first Google Docs edits. No sharing, original mutations or implicit destinations. */
import { ToolArgsError } from '@phoenix-ai/dsh-tools'
import { workspaceFileId } from './office-reads.ts'

type Row = Record<string, unknown>
const ID = /^[A-Za-z0-9_-]{8,128}$/u
const TAB = /^[A-Za-z0-9_.:-]{1,128}$/u
const DOCS = 'application/vnd.google-apps.document'
const FOLDER = 'application/vnd.google-apps.folder'
const MAX_TEXT = 48_000
const MAX_APPEND = 9_000
const FORBIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\p{Co}\p{Cs}]/u

function row(value: unknown): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('Google returned an invalid object.')
  return value as Row
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) throw Error('Google returned an invalid file identity.')
  return value
}
function requiredString(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || FORBIDDEN.test(value)) throw Error('Invalid or oversized text.')
  return value
}
function appendText(value: unknown): string { return requiredString(value, MAX_APPEND) }
function exactTab(value: unknown): string {
  if (typeof value !== 'string' || !TAB.test(value)) throw Error('Supply the exact Google Docs tab ID.')
  return value
}
function privateLocation(value: Row): boolean {
  return value.trashed === false && value.driveId === undefined
}

/** Validated, exactly reviewable inputs for an append to a private copy. */
export type DocsCopyAppend = { sourceId: string; title: string; tabId: string; text: string }
/** Parse the exact approved copy-append arguments without changing literal content.
 * @param value - Untrusted operation arguments.
 * @returns Strict source, destination, tab and text parameters.
 */
export function parseDocsCopyAppend(value: unknown): DocsCopyAppend {
  try {
    const args = row(value)
    if (Object.keys(args).length < 4 || Object.keys(args).some(key => !['document_id','destination_title','tab_id','text','placement'].includes(key))) throw Error('Unexpected edit arguments.')
    if (args.placement !== undefined && args.placement !== 'literal' && args.placement !== 'new-paragraph') throw Error('Invalid append placement.')
    if (typeof args.document_id !== 'string') throw Error('An exact source ID is required.')
    const title = requiredString(args.destination_title, 160)
    if (/\r|\n|\t/u.test(title) || title.trim() !== title) throw Error('Destination title must be exact and single-line.')
    const literal = appendText(args.text)
    // Make paragraph placement explicit: the model need not emit invisible leading whitespace.
    const text = args.placement === 'new-paragraph' && !literal.startsWith('\n') ? appendText('\n' + literal) : literal
    return { sourceId: workspaceFileId(args.document_id, 'document'), title, tabId: exactTab(args.tab_id), text }
  } catch {
    throw new ToolArgsError(['Provide an exact source document, single-line private copy title, tab ID, literal nonblank text up to 9000 characters, and optional literal or new-paragraph placement.'])
  }
}

/** Confirm the source is a copyable native document with matching identity.
 * @param value - Drive file metadata.
 * @param sourceId - Approved original file ID.
 * @returns Verified source identity and name.
 */
export function verifyDocsCopySource(value: unknown, sourceId: string): { id: string; name: string } {
  const file = row(value)
  if (id(file.id) !== sourceId || file.mimeType !== DOCS || !privateLocation(file) || row(file.capabilities).canCopy !== true) throw Error('Source is not an available copyable native document in My Drive.')
  return { id: sourceId, name: requiredString(file.name, 500) }
}
/** Check the account-owned, non-trashed My Drive folder returned for root.
 * @param value - Drive root metadata.
 * @returns Verified root ID.
 */
export function projectPrivateDriveRoot(value: unknown): string {
  const file = row(value)
  if (file.mimeType !== FOLDER || file.ownedByMe !== true || !privateLocation(file)) throw Error('Cannot verify the account-owned My Drive root.')
  return id(file.id)
}
/** Confirm a distinct native copy at the intended account-owned parent.
 * @param value - Drive copy metadata.
 * @param sourceId - Original file ID which must never be edited.
 * @param title - Exact approved new title.
 * @param rootId - Verified private root ID.
 * @returns Verified private copy identity and title.
 */
export function verifyPrivateDocsCopy(value: unknown, sourceId: string, title: string, rootId: string): { id: string; title: string } {
  const created = verifyPrivateDocsCreated(value, title, rootId)
  if (created.id === sourceId) throw Error('Cannot verify a distinct copy; never edit the original.')
  return created
}
/** Verify a new account-owned native document at the approved private root.
 * @param value - Drive result metadata.
 * @param title - Exact approved title.
 * @param rootId - Verified private My Drive root.
 * @returns Verified new document identity and title.
 */
export function verifyPrivateDocsCreated(value: unknown, title: string, rootId: string): { id: string; title: string } {
  const file = row(value)
  const documentId = id(file.id)
  if (documentId === rootId || file.name !== title || file.mimeType !== DOCS
    || file.ownedByMe !== true || !privateLocation(file)
    || !Array.isArray(file.parents) || file.parents.length !== 1 || file.parents[0] !== rootId) throw Error('Cannot verify the distinct account-owned document in the intended parent.')
  return { id: documentId, title }
}
/** Require a complete permission list containing only the active user owner.
 * @param value - Drive permission listing.
 * @returns Verified owner permission ID for cross-checking.
 */
export function assertOwnerOnlyPermissions(value: unknown): string {
  const result = row(value)
  if (result.nextPageToken !== undefined || !Array.isArray(result.permissions) || result.permissions.length !== 1) throw Error('The complete permission list is not owner-only.')
  const owner = row(result.permissions[0])
  if (typeof owner.id !== 'string' || !owner.id || owner.type !== 'user' || owner.role !== 'owner'
    || (owner.deleted !== undefined && owner.deleted !== false) || (owner.pendingOwner !== undefined && owner.pendingOwner !== false)) throw Error('The copy is not verified owner-only.')
  return owner.id
}

/** Exact supported tab text and revision used to limit and verify an append. */
export type EditableDocsTab = { tabId: string; revision: string; text: string }
function noSuggestions(value: Row): void {
  if (Object.keys(value).some(key => key.startsWith('suggested'))) throw Error('Suggested changes are not supported for this edit.')
}
function onlyKeys(value: Row, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw Error('Unsupported Google Docs structure; use a text-only copy workflow.')
}
/** Parse only supported text runs with exact UTF-16 geometry and tab identity.
 * @param value - Native Docs response.
 * @param copyId - Expected document ID.
 * @param tabId - Approved exact tab ID.
 * @returns Verified tab text and revision.
 */
export function readEditableDocsTab(value: unknown, copyId: string, tabId: string): EditableDocsTab {
  const doc = row(value)
  if (doc.documentId !== copyId) throw Error('Document identity does not match the private copy.')
  const revision = requiredString(doc.revisionId, 512)
  const seen = new Set<string>()
  let selected: Row | undefined
  function visit(tabs: unknown, depth = 0): void {
    if (!Array.isArray(tabs) || depth > 4) throw Error('Incomplete or oversized tab topology.')
    for (const value of tabs) {
      const tab = row(value)
      const candidate = exactTab(row(tab.tabProperties).tabId)
      if (seen.has(candidate) || seen.size >= 64) throw Error('Ambiguous or oversized tab topology.')
      seen.add(candidate)
      if (candidate === tabId) selected = row(tab.documentTab)
      if (tab.childTabs !== undefined) visit(tab.childTabs, depth + 1)
    }
  }
  visit(doc.tabs)
  if (!selected) throw Error('Exact editable tab not found in the copy.')
  const content = row(selected.body).content
  if (!Array.isArray(content) || content.length < 2 || content.length > 8_000) throw Error('Unsupported or oversized body.')
  const parts: string[] = []
  let index = 1, nodes = 0
  for (let i = 0; i < content.length; i++) {
    const node = row(content[i]); noSuggestions(node)
    if (i === 0) {
      onlyKeys(node, ['sectionBreak','startIndex','endIndex'])
      if (node.sectionBreak === undefined || node.endIndex !== 1 || (node.startIndex !== undefined && node.startIndex !== 0)) throw Error('Unsupported body origin.')
      noSuggestions(row(node.sectionBreak))
      continue
    }
    onlyKeys(node, ['paragraph','startIndex','endIndex'])
    const paragraph = row(node.paragraph); noSuggestions(paragraph)
    onlyKeys(paragraph, ['elements','paragraphStyle'])
    if (node.startIndex !== index || !Array.isArray(paragraph.elements) || !paragraph.elements.length) throw Error('Incomplete paragraph indexes.')
    for (const value of paragraph.elements) {
      if (++nodes > 8_000) throw Error('Oversized body.')
      const element = row(value); noSuggestions(element)
      onlyKeys(element, ['startIndex','endIndex','textRun'])
      const run = row(element.textRun); noSuggestions(run)
      onlyKeys(run, ['content','textStyle'])
      if (typeof run.content !== 'string' || !run.content || FORBIDDEN.test(run.content) || element.startIndex !== index || element.endIndex !== index + run.content.length) throw Error('Unsupported text run or indexes.')
      index += run.content.length
      if (index - 1 > MAX_TEXT) throw Error('Oversized body.')
      parts.push(run.content)
    }
    if (node.endIndex !== index || !parts[parts.length - 1]?.endsWith('\n')) throw Error('Unsupported paragraph termination.')
  }
  // Every admitted paragraph above already ends with a newline, and the body has at least one paragraph.
  return { tabId, revision, text: parts.join('') }
}
/** Build one exact literal append conditioned on the verified revision.
 * @param before - Verified tab before editing.
 * @param text - Approved exact append text.
 * @returns Bounded Docs batch update request.
 */
export function buildDocsAppendRequest(before: EditableDocsTab, text: string) {
  if (!before.text.endsWith('\n') || before.text.length + text.length > MAX_TEXT) throw Error('The result exceeds the verified text-body limit.')
  return {
    writeControl: { requiredRevisionId: requiredString(before.revision, 512) },
    requests: [{ insertText: { endOfSegmentLocation: { tabId: exactTab(before.tabId) }, text: appendText(text) } }],
  }
}
/** Reject any mismatch between the expected append and independent readback.
 * @param before - Verified tab before editing.
 * @param after - Independently read tab after editing.
 * @param text - Exact approved appended text.
 */
export function verifyDocsAppendReadback(before: EditableDocsTab, after: EditableDocsTab, text: string): void {
  if (before.tabId !== after.tabId || !after.revision || before.revision === after.revision || after.text !== before.text.slice(0, -1) + text + '\n') throw Error('The exact append could not be confirmed in this copy.')
}
