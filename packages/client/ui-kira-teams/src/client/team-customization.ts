/** User-owned names and portraits for the 21 fixed PHOENIX Living Team slots.
 * Stored only in this browser's IndexedDB. Never changes runtime routing ids.
 */
import type { ModelAvatarKind } from './ModelActivityAvatar.tsx'

/** Immutable team slots in the order used by the portrait atlas. */
export const LIVING_TEAM_KINDS = [
  'kira','vortice','aurora','atlas','nova','lumen','helix','prisma','orion','vega',
  'eclipse','argo','solaria','nexo','astra','lyra','zenith','cobalto','quasar','senda','orbita',
] as const satisfies readonly ModelAvatarKind[]
/** Stable slot identifier, independent of the name shown to users. */
export type LivingTeamKind = typeof LIVING_TEAM_KINDS[number]
/** Saved display-name overrides keyed by immutable slot. */
export type TeamDisplayNames = Partial<Record<LivingTeamKind, string>>
/** Canonical default labels, used only to guard against ambiguous @mentions. */
export const DEFAULT_TEAM_NAMES: Readonly<Record<LivingTeamKind, string>> = {
  kira: 'Kira', vortice:'Vórtice', aurora:'Aurora', atlas:'Atlas', nova:'Nova',
  lumen:'Lumen', helix:'Helix', prisma:'Prisma', orion:'Orión', vega:'Vega',
  eclipse:'Eclipse', argo:'Argo', solaria:'Solaria', nexo:'Nexo', astra:'Astra',
  lyra:'Lyra', zenith:'Zenith', cobalto:'Cobalto', quasar:'Quasar', senda:'Senda', orbita:'Órbita',
}
function comparisonKey(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLocaleLowerCase().trim()
}

const DB_NAME = 'phoenix-living-team-profiles-v1'
const STORE = 'members'
const EVENT = 'phoenix:living-team-profiles-changed'
const MAX_IMAGE = 8 * 1024 * 1024

function validKind(value: string): asserts value is LivingTeamKind {
  if (!(LIVING_TEAM_KINDS as readonly string[]).includes(value)) throw new Error('Perfil del equipo desconocido.')
}
/**
 * Collapse whitespace and reject unsupported characters or lengths.
 * @param value - Proposed display name.
 * @returns Normalized name suitable for profile storage.
 */
export function normalizeTeamName(value: string): string {
  const name = value.normalize('NFC').replace(/\s+/gu, ' ').trim()
  if (name.length < 2 || name.length > 48 || !/^[\p{L}\p{N}][\p{L}\p{N} ._'-]*$/u.test(name)) {
    throw new Error('Usa un nombre de 2 a 48 caracteres, sin etiquetas ni símbolos de código.')
  }
  return name
}
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('El almacenamiento privado de perfiles no está disponible.')); return }
    const open = indexedDB.open(DB_NAME, 1)
    open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE) }
    open.onerror = () => { reject(open.error ?? new Error('No se pudieron abrir los perfiles del equipo.')) }
    open.onblocked = () => { reject(new Error('El almacenamiento está bloqueado por otra ventana.')) }
    open.onsuccess = () => { resolve(open.result) }
  })
}
function resultOf<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => { resolve(request.result) }
    request.onerror = () => { reject(request.error ?? new Error('La lectura del perfil falló.')) }
  })
}
function complete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => { resolve() }
    tx.onerror = () => { reject(tx.error ?? new Error('No se pudo guardar el perfil.')) }
    tx.onabort = () => { reject(tx.error ?? new Error('Se canceló la escritura del perfil.')) }
  })
}
function notify(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT))
}
/**
 * Current names, keyed by immutable team slot. Names never become runtime ids.
 * @returns Saved names only; uncustomized slots are omitted.
 */
export async function readTeamNames(): Promise<TeamDisplayNames> {
  const db = await openDatabase()
  try {
    const store = db.transaction(STORE, 'readonly').objectStore(STORE)
    const pairs = await Promise.all(LIVING_TEAM_KINDS.map(async (kind) => {
      const value: unknown = await resultOf(store.get(kind + ':name'))
      return [kind, typeof value === 'string' ? value : undefined] as const
    }))
    return Object.fromEntries(pairs.filter((pair): pair is readonly [LivingTeamKind, string] => pair[1] !== undefined))
  } finally { db.close() }
}
/**
 * Save one or all names in a single transaction after strict validation.
 * @param changes - Slot-to-name updates to validate and save atomically.
 */
export async function saveTeamNames(changes: TeamDisplayNames): Promise<void> {
  const pairs = Object.entries(changes).map(([id, raw]) => {
    validKind(id)
    if (typeof raw !== 'string') throw new Error('Nombre del equipo inválido.')
    return [id, normalizeTeamName(raw)] as const
  })
  if (pairs.length === 0) return
  const previous = await readTeamNames()
  const merged: TeamDisplayNames = { ...previous, ...Object.fromEntries(pairs) }
  const labels = new Set<string>()
  for (const kind of LIVING_TEAM_KINDS) {
    const normalized = comparisonKey(merged[kind] ?? DEFAULT_TEAM_NAMES[kind])
    if (labels.has(normalized)) throw new Error('Dos integrantes no pueden compartir el mismo nombre visible.')
    labels.add(normalized)
  }
  const db = await openDatabase()
  try {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    for (const [kind, name] of pairs) store.put(name, kind + ':name')
    await complete(tx)
  } finally { db.close() }
  notify()
}
/**
 * Restore the public name, still checking collisions with other custom aliases.
 * @param kind - Slot whose label should revert to its canonical name.
 */
export async function resetTeamName(kind: LivingTeamKind): Promise<void> {
  validKind(kind)
  await saveTeamNames({ [kind]: DEFAULT_TEAM_NAMES[kind] })
}
/**
 * Read the personalized portrait from browser-local storage.
 * @param kind - Slot owning the portrait.
 * @returns The stored WebP or undefined if absent or incompatible.
 */
export async function readTeamPortrait(kind: LivingTeamKind): Promise<Blob | undefined> {
  validKind(kind)
  const db = await openDatabase()
  try {
    const value: unknown = await resultOf(db.transaction(STORE, 'readonly').objectStore(STORE).get(kind + ':portrait'))
    return value instanceof Blob && value.type === 'image/webp' ? value : undefined
  } finally { db.close() }
}
/**
 * Save a validated portrait and notify the local profile listeners.
 * @param kind - Slot receiving the portrait.
 * @param portrait - Nonempty WebP no larger than eight mebibytes.
 */
export async function saveTeamPortrait(kind: LivingTeamKind, portrait: Blob): Promise<void> {
  validKind(kind)
  if (portrait.type !== 'image/webp' || portrait.size === 0 || portrait.size > MAX_IMAGE) throw new Error('Se necesita un retrato WebP validado.')
  const db = await openDatabase()
  try {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(portrait, kind + ':portrait')
    await complete(tx)
  } finally { db.close() }
  notify()
}
/**
 * Remove the personalized portrait without changing the name or comic variant.
 * @param kind - Slot whose stored portrait should be removed.
 */
export async function resetTeamPortrait(kind: LivingTeamKind): Promise<void> {
  validKind(kind)
  const db = await openDatabase()
  try {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(kind + ':portrait')
    await complete(tx)
  } finally { db.close() }
  notify()
}
/**
 * Observe local profile changes and window focus.
 * @param listener - Callback for checking the latest browser-local profiles.
 * @returns A cleanup function that removes both listeners.
 */
export function subscribeTeamProfiles(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(EVENT, listener)
  window.addEventListener('focus', listener)
  return () => {
    window.removeEventListener(EVENT, listener)
    window.removeEventListener('focus', listener)
  }
}
/**
 * Strict raster decode, bounded square crop and metadata-stripped WebP.
 * @param image - User-selected JPEG, PNG, or WebP input within the allowed size.
 * @returns A centered 512-pixel square WebP.
 */
export async function normalizeTeamPortrait(image: Blob): Promise<Blob> {
  if (image.size === 0 || image.size > MAX_IMAGE ||
    !['image/jpeg','image/png','image/webp'].includes(image.type)) {
    throw new Error('Selecciona un JPG, PNG o WebP de máximo 8 MB.')
  }
  const header = new Uint8Array(await image.slice(0, 16).arrayBuffer())
  const valid = (header[0] === 255 && header[1] === 216 && header[2] === 255)
    || (header[0] === 137 && header[1] === 80 && header[2] === 78 && header[3] === 71)
    || (header[0] === 82 && header[1] === 73 && header[2] === 70 && header[3] === 70
      && header[8] === 87 && header[9] === 69 && header[10] === 66 && header[11] === 80)
  if (!valid) throw new Error('El archivo no contiene una imagen raster válida.')
  const bitmap = await createImageBitmap(image, { imageOrientation: 'from-image' })
  try {
    if (bitmap.width < 64 || bitmap.height < 64 || bitmap.width * bitmap.height > 40_000_000) {
      throw new Error('Las dimensiones de la imagen no son compatibles.')
    }
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 512
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('El editor de imágenes no está disponible.')
    const side = Math.min(bitmap.width, bitmap.height)
    context.drawImage(bitmap, (bitmap.width-side)/2, (bitmap.height-side)/2, side, side, 0, 0, 512, 512)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob === null) reject(new Error('No se pudo preparar el avatar.'))
        else resolve(blob)
      }, 'image/webp', .88)
    })
  } finally { bitmap.close() }
}

/**
 * Separate comic variants preserve all original and personalized portraits.
 * @param kind - Slot whose separate comic variant should be read.
 * @returns The stored comic WebP, or undefined when not available.
 */
export async function readTeamComicPortrait(kind: LivingTeamKind): Promise<Blob | undefined> {
  validKind(kind)
  const db = await openDatabase()
  try {
    const value: unknown = await resultOf(db.transaction(STORE, 'readonly').objectStore(STORE).get(kind + ':comic'))
    return value instanceof Blob && value.type === 'image/webp' ? value : undefined
  } finally { db.close() }
}
/**
 * Import the approved 7 × 3 square-cell portrait atlas locally, atomically.
 * @param file - Raster sheet containing 21 square portrait cells in slot order.
 */
export async function importTeamComicAtlas(file: Blob): Promise<void> {
  if (file.size === 0 || file.size > MAX_IMAGE || !['image/png','image/webp','image/jpeg'].includes(file.type)) throw new Error('Selecciona la lámina de 21 avatares PNG, WebP o JPEG (máximo 8 MB).')
  const bitmap = await createImageBitmap(file)
  const portraits: Blob[] = []
  try {
    if (bitmap.width % 7 !== 0 || bitmap.height % 3 !== 0 || bitmap.width / 7 !== bitmap.height / 3 || bitmap.width / 7 < 96 || bitmap.width / 7 > 1024) throw new Error('La lámina debe tener 7 columnas y 3 filas de celdas cuadradas, sin texto ni márgenes.')
    const size = bitmap.width / 7
    const canvas = document.createElement('canvas')
    canvas.width = 256; canvas.height = 256
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('No se pudo abrir el editor local.')
    for (let index = 0; index < LIVING_TEAM_KINDS.length; index++) {
      context.clearRect(0, 0, 256, 256)
      context.drawImage(bitmap, (index % 7) * size, Math.floor(index / 7) * size, size, size, 0, 0, 256, 256)
      const portrait = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob !== null && blob.type === 'image/webp' && blob.size > 0) resolve(blob)
          else reject(new Error('No se pudo preparar el avatar.'))
        }, 'image/webp', .9)
      })
      portraits.push(portrait)
    }
  } finally { bitmap.close() }
  const db = await openDatabase()
  try {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    LIVING_TEAM_KINDS.forEach((kind, index) => store.put(portraits[index], kind + ':comic'))
    await complete(tx)
  } finally { db.close() }
  notify()
}

/** User-owned visual team member; runtime slots and permissions remain immutable. */
export interface StudioMember {
  kind: LivingTeamKind
  name: string
  specialty: string
  portrait?: Blob
}
/** Saved visual collection, independent from active profiles. */
export interface StudioTeam {
  title: string
  direction: string
  themed?: boolean
  members: StudioMember[]
}
const STUDIO_KEY = 'studio:collections:v1'

/** Validate a team draft without altering storage or runtime slots. */
export function validateStudioTeam(team: StudioTeam): StudioTeam {
  const title = normalizeTeamName(team.title)
  if (team.members.length < 2 || team.members.length > LIVING_TEAM_KINDS.length || team.direction.length > 180 || !team.members.some(member => member.kind === 'kira')) throw new Error('Incluye un líder y entre uno y veinte especialistas.')
  const slots = new Set<LivingTeamKind>()
  const labels = new Set<string>()
  const members = team.members.map((member) => {
    validKind(member.kind)
    const name = normalizeTeamName(member.name)
    const specialty = member.specialty.trim()
    if (specialty.length === 0 || specialty.length > 100) throw new Error('Escribe una especialidad visual de hasta 100 caracteres.')
    const label = comparisonKey(name)
    if (slots.has(member.kind) || labels.has(label)) throw new Error('Los integrantes deben ser únicos.')
    slots.add(member.kind); labels.add(label)
    if (member.portrait !== undefined && (member.portrait.type !== 'image/webp' || member.portrait.size === 0 || member.portrait.size > MAX_IMAGE)) throw new Error('Retrato inválido.')
    return { ...member, name, specialty }
  })
  return { title, direction: team.direction, themed: team.themed === true, members }
}
/** Read independently saved visual teams from local IndexedDB. */
export async function readStudioTeams(): Promise<StudioTeam[]> {
  const db = await openDatabase()
  try {
    const value: unknown = await resultOf(db.transaction(STORE, 'readonly').objectStore(STORE).get(STUDIO_KEY))
    return Array.isArray(value) ? (value as StudioTeam[]).map(validateStudioTeam) : []
  } finally { db.close() }
}
/** Save or replace a named collection without altering active profiles. */
export async function saveStudioTeam(team: StudioTeam): Promise<StudioTeam[]> {
  const clean = validateStudioTeam(team)
  const db = await openDatabase()
  try {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const value: unknown = await resultOf(store.get(STUDIO_KEY))
    const previous = Array.isArray(value) ? (value as StudioTeam[]).map(validateStudioTeam) : []
    const next = [...previous.filter(item => item.title !== clean.title), clean]
    store.put(next, STUDIO_KEY)
    await complete(tx)
    return next
  } finally { db.close() }
}
/** Apply a visual collection atomically to existing profiles after explicit user approval. */
export async function applyStudioAppearance(team: StudioTeam): Promise<void> {
  const clean = validateStudioTeam(team)
  const db = await openDatabase()
  try {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const current = await Promise.all(LIVING_TEAM_KINDS.map(async (kind) => {
      const value: unknown = await resultOf(store.get(kind + ':name'))
      return [kind, typeof value === 'string' ? value : DEFAULT_TEAM_NAMES[kind]] as const
    }))
    const names = new Map(current)
    for (const member of clean.members) names.set(member.kind, member.name)
    if (new Set(Array.from(names.values(), comparisonKey)).size !== names.size) throw new Error('Los nombres coinciden con otros perfiles existentes.')
    for (const member of clean.members) {
      store.put(member.name, member.kind + ':name')
      if (member.portrait !== undefined) store.put(member.portrait, member.kind + ':portrait')
    }
    await complete(tx)
  } finally { db.close() }
  notify()
}
