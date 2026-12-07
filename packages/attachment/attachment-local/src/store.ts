/** Content-addressed, owner-private local attachment storage. */

import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, link, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { dirname, join, parse, resolve } from 'node:path'
import {
  AttachmentError,
  AttachmentId,
  decodeTextAttachmentWindow,
  textAttachmentWindowEnd,
} from '@phoenix-ai/dsh-attachment'
import type {
  FileAttachmentLimits,
  FileAttachmentRef,
  ImageAttachmentLimits,
  ImageAttachmentRef,
  SaveImageAttachment,
  SaveFileAttachment,
  StoredFileAttachment,
  StoredImageAttachment,
  TextAttachmentPage,
} from '@phoenix-ai/dsh-attachment'
import { normalizeImage } from './normalization.ts'
import type { NormalizationPolicy } from './normalization.ts'
import { detectImage, probeImage } from './image.ts'
import type { DetectedImage } from './image.ts'

const ID_PATTERN = /^sha256:([a-f0-9]{64})$/
const durableHomes = new Set<string>()
const STAGING_CHUNK_BYTES = 1024 * 1024

function digest(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function displayName(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  // Strip both separator styles by hand: a POSIX host treats `\` as an
  // ordinary character, so path.basename would keep a Windows client's full
  // local path and leak it into the reference and the session log.
  const leaf = value.slice(Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1)
  const clean = leaf.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255)
  return clean === '' ? undefined : clean
}

function objectPath(root: string, sha256: string): string {
  return join(root, 'objects', sha256.slice(0, 2), sha256)
}

function ensureReference(ref: { attachmentId: AttachmentId }): string {
  const match = ID_PATTERN.exec(String(ref.attachmentId))
  if (match?.[1] === undefined) throw new AttachmentError('Attachment reference is invalid.', 'INVALID_ATTACHMENT_REF')
  return match[1]
}

async function inspectMetadata(
  data: Uint8Array,
  declaredMediaType: ImageAttachmentRef['mediaType'],
  limits: ImageAttachmentLimits,
): Promise<DetectedImage> {
  if (data.byteLength === 0) throw new AttachmentError('Image is empty.', 'INVALID_IMAGE')
  const detected = await detectImage(data, { maxPixels: limits.maxImagePixels, maxDimension: limits.maxImageDimension })
  if (detected.mediaType !== declaredMediaType) throw new AttachmentError('Declared image type does not match its bytes.', 'IMAGE_TYPE_MISMATCH')
  return detected
}

/**
 * Run the full admission policy for one image without touching storage,
 * including normalization: a batch whose members all validate cannot later
 * be refused by the normalized image byte cap during publication.
 * @param input - encoded bytes and declared metadata.
 * @param limits - resolved source admission policy.
 * @param policy - resolved normalization policy.
 * @returns completion after the raster has been decoded and its normalized version proven to fit.
 */
export async function validateImageFile(
  input: SaveImageAttachment,
  limits: ImageAttachmentLimits,
  policy: NormalizationPolicy,
): Promise<void> {
  await prepareImageFile(input, limits, policy)
}

/** Fully prepared normalized object, verified before any batch member is persisted. */
export interface PreparedImageFile {
  /** Deterministic normalized bytes whose digest is {@link ref.attachmentId}. */
  data: Uint8Array
  /** Durable reference describing {@link data}. */
  ref: ImageAttachmentRef
}

/**
 * Decode, normalize, and verify one submitted image without touching storage.
 * @param input - submitted encoded bytes and declared media type.
 * @param limits - source admission policy.
 * @param policy - independent normalization policy.
 * @returns immutable reference facts beside bytes ready for atomic publication.
 */
export async function prepareImageFile(
  input: SaveImageAttachment,
  limits: ImageAttachmentLimits,
  policy: NormalizationPolicy,
): Promise<PreparedImageFile> {
  if (input.data.byteLength > limits.maxImageBytes) {
    throw new AttachmentError('Image exceeds the configured byte limit.', 'IMAGE_TOO_LARGE')
  }
  const detected = await inspectMetadata(input.data, input.mediaType, limits)
  const normalized = await normalizeImage(input.data, detected, policy)
  const sha256 = digest(normalized.data)
  const name = displayName(input.name)
  const downscaled = detected.width !== normalized.width || detected.height !== normalized.height
  return {
    data: normalized.data,
    ref: {
      attachmentId: AttachmentId(`sha256:${sha256}`),
      mediaType: normalized.mediaType,
      width: normalized.width,
      height: normalized.height,
      bytes: normalized.data.byteLength,
      ...(name !== undefined ? { name } : {}),
      ...downscaled ? { originalDimensions: { width: detected.width, height: detected.height } } : {},
    },
  }
}

/**
 * Make a directory's entries durable (fsync on a read-only directory handle).
 * A synced file alone does not survive a crash when its directory entry never
 * reached storage, so the publication directory is synced before a durable
 * reference is reported.
 */
async function syncDirectory(path: string): Promise<void> {
  /* v8 ignore next -- Windows cannot open directory handles; NTFS metadata journaling owns entry durability there. */
  if (process.platform === 'win32') return
  /* v8 ignore start -- Windows cannot exercise directory fsync; POSIX behavior tests enforce this peer. */
  const handle = await open(path, constants.O_RDONLY)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  /* v8 ignore stop */
}

/**
 * Create one private directory tree and persist every ancestor entry up to a
 * caller-vouched durable boundary. The walk deliberately ignores what mkdir
 * reports as newly created: a concurrent first save can create a level this
 * process then merely observes, so "already existed" is not "already durable"
 * — the entry may still be unsynced in the creator, and a crash would drop a
 * directory the session checkpoint already references. Re-syncing a durable
 * entry is harmless; skipping an unsynced one is not.
 * @param path - absolute directory to create.
 * @param boundary - absolute ancestor the caller vouches is already durable.
 */
async function ensureDurableDirectory(path: string, boundary: string): Promise<void> {
  const target = resolve(path)
  const stop = resolve(boundary)
  await mkdir(target, { recursive: true, mode: 0o700 })
  await chmod(target, 0o700)
  let level = target
  while (level !== stop) {
    const parent = dirname(level)
    await syncDirectory(parent)
    /* v8 ignore next -- filesystem-root guard: callers pass a boundary that is an ancestor of path, so the walk reaches it first. */
    if (parent === level) return
    level = parent
  }
}

/**
 * Establish this process's proof that one DSH_HOME entry and every ancestor
 * below the filesystem root are durable. Mere existence is insufficient: a
 * concurrent process may have created the directory but not synced its parent.
 */
async function ensureDurableHome(path: string): Promise<string> {
  const home = resolve(path)
  if (!durableHomes.has(home)) {
    await ensureDurableDirectory(home, parse(home).root)
    durableHomes.add(home)
  }
  return home
}

/** One atomic publication path for all verified content-addressed attachments. */
async function publishPreparedAttachment<Ref extends { attachmentId: AttachmentId; bytes: number }>(
  root: string,
  prepared: { data: Uint8Array; ref: Ref },
  writeFailure: string,
): Promise<Ref> {
  const { data } = prepared
  const ref = structuredClone(prepared.ref)
  const sha256 = ensureReference(ref)
  if (digest(data) !== sha256 || data.byteLength !== ref.bytes) {
    throw new AttachmentError('Prepared attachment bytes do not match their reference.', 'ATTACHMENT_CORRUPT')
  }
  const bucket = join(root, 'objects', sha256.slice(0, 2))
  const staging = join(root, 'tmp')
  // Establish DSH_HOME itself against the filesystem root once per process.
  // Every process performs that proof independently, so observing a directory
  // another process created can never be mistaken for durable publication.
  const boundary = await ensureDurableHome(dirname(dirname(resolve(root))))
  await ensureDurableDirectory(bucket, boundary)
  await ensureDurableDirectory(staging, boundary)
  const temporary = join(staging, randomUUID())
  const target = objectPath(root, sha256)
  let handle
  try {
    handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
    // The caller still owns its typed array. Snapshot each bounded chunk and
    // verify exactly the bytes written before the private file can be linked.
    const stagedDigest = createHash('sha256')
    for (let offset = 0; offset < ref.bytes; offset += STAGING_CHUNK_BYTES) {
      const chunk = new Uint8Array(data.subarray(offset, Math.min(ref.bytes, offset + STAGING_CHUNK_BYTES)))
      stagedDigest.update(chunk)
      await handle.writeFile(chunk)
    }
    if (stagedDigest.digest('hex') !== sha256) {
      throw new AttachmentError('Attachment bytes changed during persistence.', 'ATTACHMENT_CORRUPT')
    }
    await handle.sync()
    await handle.close()
    handle = undefined
    try {
      await link(temporary, target)
    } catch (error) {
      /* v8 ignore next -- Private same-filesystem directories make EEXIST the only recoverable link race. */
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      const existing = new Uint8Array(await readFile(target))
      if (digest(existing) !== sha256) throw new AttachmentError('Stored attachment failed integrity verification.', 'ATTACHMENT_CORRUPT')
    }
    // Persist the target entry and close a concurrent bucket-creation window
    // before the reference can reach a session checkpoint. The dedup path
    // repeats both syncs because it may observe another writer's link before
    // that writer reaches its own durability boundary.
    await syncDirectory(bucket)
    await syncDirectory(join(root, 'objects'))
    await unlink(temporary)
  } catch (error) {
    /* v8 ignore next -- A descriptor can remain open only when the underlying write/sync/close operation fails. */
    if (handle !== undefined) await handle.close().catch(
      /* v8 ignore next -- Close failure is superseded by the storage operation that entered cleanup. */
      () => {},
    )
    await unlink(temporary).catch(
      /* v8 ignore next -- The callback requires a second independent staging-unlink failure. */
      (cleanupError: unknown) => {
        /* v8 ignore next -- Cleanup is best-effort only for a staging file already removed by a failed operation. */
        if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) throw cleanupError
      },
    )
    if (error instanceof AttachmentError) throw error
    throw new AttachmentError(writeFailure, 'ATTACHMENT_WRITE_FAILED', { cause: error })
  }
  return ref
}

/**
 * Publish one already verified normalized image below a versioned attachment root.
 * @param root - absolute `DSH_HOME/attachments/v1` root.
 * @param prepared - deterministic normalized bytes and reference.
 * @returns durable content-addressed normalized image reference.
 */
export async function commitPreparedImageFile(
  root: string,
  prepared: PreparedImageFile,
): Promise<ImageAttachmentRef> {
  return publishPreparedAttachment(root, prepared, 'Unable to persist image attachment.')
}

/**
 * Decode and normalize one image once, then publish the prepared object.
 * @param root - absolute `DSH_HOME/attachments/v1` root.
 * @param input - submitted encoded bytes and declared media type.
 * @param limits - resolved source admission policy.
 * @param policy - resolved normalization policy.
 * @returns durable content-addressed normalized image reference.
 */
export async function saveImageFile(
  root: string,
  input: SaveImageAttachment,
  limits: ImageAttachmentLimits,
  policy: NormalizationPolicy,
): Promise<ImageAttachmentRef> {
  return commitPreparedImageFile(root, await prepareImageFile(input, limits, policy))
}

/** Load one object with identical filesystem and cancellation handling for every attachment kind. */
async function readAttachmentObject(
  root: string,
  sha256: string,
  signal: AbortSignal | undefined,
  readFailure: string,
): Promise<Uint8Array> {
  let data: Uint8Array
  try {
    data = new Uint8Array(await readFile(objectPath(root, sha256), { signal }))
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new AttachmentError('Attachment object is missing.', 'ATTACHMENT_NOT_FOUND')
    throw new AttachmentError(readFailure, 'ATTACHMENT_READ_FAILED', { cause: error })
  }
  signal?.throwIfAborted()
  return data
}

/**
 * Read and verify one content-addressed image.
 * @param root - absolute `DSH_HOME/attachments/v1` root.
 * @param ref - reference recorded in the session log.
 * @param signal - optional cancellation for filesystem and verification work.
 * @returns verified bytes and reference.
 * @throws the signal reason when aborted, or an AttachmentError when verification fails.
 */
export async function readImageFile(
  root: string,
  ref: ImageAttachmentRef,
  signal?: AbortSignal,
): Promise<StoredImageAttachment> {
  signal?.throwIfAborted()
  const sha256 = ensureReference(ref)
  const data = await readAttachmentObject(root, sha256, signal, 'Unable to read image attachment.')
  if (digest(data) !== sha256) throw new AttachmentError('Stored attachment failed integrity verification.', 'ATTACHMENT_CORRUPT')
  // The digest proves these are the exact bytes admission fully decoded, so
  // the read path only re-derives the header fields (no raster decode, no
  // per-request pixel amplification on history replay).
  const metadata = await probeImage(data)
  signal?.throwIfAborted()
  if (metadata.mediaType !== ref.mediaType || data.byteLength !== ref.bytes
    || metadata.width !== ref.width || metadata.height !== ref.height) {
    throw new AttachmentError('Stored attachment metadata does not match its reference.', 'ATTACHMENT_CORRUPT')
  }
  return { ref, data }
}

/** Fully prepared arbitrary-file bytes, verified before publication. */
export interface PreparedFileAttachment {
  /** Immutable bytes whose digest is {@link ref.attachmentId}. */
  data: Uint8Array
  /** Durable reference describing {@link data}. */
  ref: FileAttachmentRef
}

/**
 * Validate and prepare one arbitrary file without touching storage.
 * @param input - encoded file metadata and content supplied by the caller.
 * @param limits - admission limits applied to the file.
 * @returns validated file data ready for an atomic commit.
 */
export function prepareFileAttachment(
  input: SaveFileAttachment,
  limits: FileAttachmentLimits,
): PreparedFileAttachment {
  if (input.data.byteLength === 0) throw new AttachmentError('File is empty.', 'INVALID_FILE')
  if (limits.maxFileBytes !== undefined && input.data.byteLength > limits.maxFileBytes) {
    throw new AttachmentError('File exceeds the configured byte limit.', 'FILE_TOO_LARGE')
  }
  const mediaType = input.mediaType.trim().toLowerCase()
  if (mediaType === '') throw new AttachmentError('File MIME type is empty.', 'UNSUPPORTED_FILE_TYPE')
  const data = new Uint8Array(input.data)
  const sha256 = digest(data)
  const name = displayName(input.name)
  return {
    data,
    ref: {
      attachmentId: AttachmentId(`sha256:${sha256}`),
      mediaType,
      bytes: data.byteLength,
      ...(name !== undefined ? { name } : {}),
    },
  }
}

/**
 * Publish one prepared arbitrary file through the same durable object store as images.
 * @param root - attachment store directory.
 * @param prepared - validated file prepared by {@link prepareFileAttachment}.
 * @returns durable reference to the committed file.
 */
export async function commitPreparedFileAttachment(
  root: string,
  prepared: PreparedFileAttachment,
): Promise<FileAttachmentRef> {
  return publishPreparedAttachment(root, prepared, 'Unable to persist file attachment.')
}

/**
 * Validate, prepare, and durably publish one arbitrary file.
 * @param root - attachment store directory.
 * @param input - encoded file metadata and content.
 * @param limits - admission limits applied to the file.
 * @returns durable reference to the committed file.
 */
export async function saveFileAttachment(
  root: string,
  input: SaveFileAttachment,
  limits: FileAttachmentLimits,
): Promise<FileAttachmentRef> {
  return commitPreparedFileAttachment(root, prepareFileAttachment(input, limits))
}

/**
 * Read and verify one content-addressed arbitrary file.
 * @param root - attachment store directory.
 * @param ref - durable file reference to read.
 * @param signal - optional cancellation signal.
 * @returns stored file metadata and content stream.
 */
export async function readFileAttachment(
  root: string,
  ref: FileAttachmentRef,
  signal?: AbortSignal,
): Promise<StoredFileAttachment> {
  signal?.throwIfAborted()
  const sha256 = ensureReference(ref)
  const data = await readAttachmentObject(root, sha256, signal, 'Unable to read file attachment.')
  if (digest(data) !== sha256 || data.byteLength !== ref.bytes) {
    throw new AttachmentError('Stored attachment metadata does not match its reference.', 'ATTACHMENT_CORRUPT')
  }
  return { ref, data }
}


/**
 * Verify the whole durable digest while keeping only one bounded text window.
 * @param root - Absolute, owner-private attachment root.
 * @param ref - Durable file reference.
 * @param offset - Start byte in the original.
 * @param maxBytes - Requested maximum page bytes.
 * @param signal - Optional cancellation signal.
 * @returns A text page only after the entire object's digest and length match.
 */
export async function readFileAttachmentTextPage(
  root: string, ref: FileAttachmentRef, offset: number, maxBytes: number, signal?: AbortSignal,
): Promise<TextAttachmentPage> {
  signal?.throwIfAborted()
  const sha256 = ensureReference(ref)
  const end = textAttachmentWindowEnd(ref, offset, maxBytes)
  const window = new Uint8Array(end - offset)
  const hash = createHash('sha256')
  let cursor = 0
  try {
    const stream = createReadStream(objectPath(root, sha256), {
      highWaterMark: 64 * 1024,
      ...(signal === undefined ? {} : { signal }),
    })
    for await (const chunk of stream as AsyncIterable<unknown>) {
      signal?.throwIfAborted()
      if (!Buffer.isBuffer(chunk)) throw new AttachmentError('Unexpected attachment stream data.', 'ATTACHMENT_READ_FAILED')
      const next = cursor + chunk.byteLength
      if (next > ref.bytes) {
        throw new AttachmentError('Stored attachment metadata does not match its reference.', 'ATTACHMENT_CORRUPT')
      }
      const copyStart = Math.max(cursor, offset)
      const copyEnd = Math.min(next, end)
      if (copyStart < copyEnd) window.set(chunk.subarray(copyStart - cursor, copyEnd - cursor), copyStart - offset)
      hash.update(chunk)
      cursor = next
    }
  } catch (error: unknown) {
    signal?.throwIfAborted()
    if (error instanceof AttachmentError) throw error
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new AttachmentError('Attachment object is missing.', 'ATTACHMENT_NOT_FOUND')
    }
    throw new AttachmentError('Unable to read file attachment.', 'ATTACHMENT_READ_FAILED', { cause: error })
  }
  signal?.throwIfAborted()
  if (cursor !== ref.bytes || hash.digest('hex') !== sha256) {
    throw new AttachmentError('Stored attachment metadata does not match its reference.', 'ATTACHMENT_CORRUPT')
  }
  return decodeTextAttachmentWindow(ref, window, offset, maxBytes)
}
