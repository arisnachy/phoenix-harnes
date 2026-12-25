import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Canonical cast identity and immutable reference fingerprint within a series. */
export interface SeriesCharacter {
  readonly id: string
  readonly name: string
  readonly aliases: readonly string[]
  readonly sha256: string
}

const digestPattern = /^[a-f0-9]{64}$/u
const maxRecords = 64
const maxPngBytes = 24 * 1024 * 1024
const writing = new Set<string>()
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function hash(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function label(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 120) throw new Error('Nombre o alias de personaje inválido.')
  const value = raw.trim().normalize('NFC').replace(/\s+/gu, ' ')
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'_-]*$/u.test(value) || digestPattern.test(value.toLowerCase())) {
    throw new Error('Nombre o alias de personaje inválido.')
  }
  return value
}

function normalized(value: string): string {
  return value.toLowerCase().normalize('NFC')
}

function aliasesOf(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 12) throw new Error('Alias de personaje inválido.')
  return raw.map(label)
}

function checkPng(png: Buffer): void {
  if (!Buffer.isBuffer(png) || png.length < 57 || png.length > maxPngBytes
    || !png.subarray(0, 8).equals(pngSignature) || png.readUInt32BE(8) !== 13
    || png.toString('ascii', 12, 16) !== 'IHDR'
    || ![png.readUInt32BE(16), png.readUInt32BE(20)].every(size => size > 0 && size <= 8192)
    || png.readUInt32BE(png.length - 12) !== 0
    || png.toString('ascii', png.length - 8, png.length - 4) !== 'IEND') {
    throw new Error('La referencia debe ser un PNG local válido.')
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

function samePath(first: string, second: string): boolean {
  return process.platform === 'win32' ? first.toLowerCase() === second.toLowerCase() : first === second
}

async function safeDirectory(path: string): Promise<void> {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await realpath(path), path)) {
    throw new Error('Ruta de personaje insegura.')
  }
}

async function seriesFolder(workspace: string, seriesId: string, create: boolean,
  leaf:readonly string[]=['characters']): Promise<string | undefined> {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(seriesId)) throw new Error('Identificador de serie inválido.')
  return guardedVisualFolder(workspace,['.artifacts','series','show-'+seriesId,...leaf],create)
}
async function guardedVisualFolder(workspace:string,parts:readonly string[],create:boolean):Promise<string|undefined>{
  let folder = await realpath(workspace)
  for (const part of parts) {
    folder = join(folder, part)
    if (create) {
      await mkdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
    }
    try { await safeDirectory(folder) } catch (error) {
      if (!create && isMissing(error)) return undefined
      throw error
    }
  }
  return folder
}

async function readOwned(path: string, maxBytes: number): Promise<Buffer> {
  const initial = await lstat(path)
  if (!initial.isFile() || initial.isSymbolicLink() || initial.nlink !== 1 || initial.size > maxBytes) {
    throw new Error('Archivo de personaje inseguro.')
  }
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== initial.size || stat.dev !== initial.dev || stat.ino !== initial.ino
      || !samePath(await realpath(path), path)) throw new Error('Archivo de personaje inseguro.')
    const content = Buffer.alloc(stat.size + 1)
    let read = 0
    while (read < content.length) {
      const block = await handle.read(content, read, content.length - read, read)
      if (block.bytesRead === 0) break
      read += block.bytesRead
    }
    if (read !== stat.size) throw new Error('Cambió el archivo de personaje durante la lectura.')
    return content.subarray(0, read)
  } finally {
    await handle.close()
  }
}

function key(folder: string, name: string): string {
  const location = process.platform === 'win32' ? folder.toLowerCase() : folder
  return hash(JSON.stringify([location, normalized(name)]))
}

async function cards(folder: string): Promise<SeriesCharacter[]> {
  const ids = (await readdir(folder)).filter(entry => digestPattern.test(entry))
  if (ids.length > maxRecords) throw new Error('El reparto de la serie excede el límite.')
  return Promise.all(ids.map(async (id) => {
    const dir = join(folder, id)
    await safeDirectory(dir)
    const value = JSON.parse((await readOwned(join(dir, 'card.json'), 8192)).toString('utf8')) as Record<string, unknown>
    const name = label(value.name)
    const aliases = aliasesOf(value.aliases)
    if (value.id !== id || key(folder, name) !== id || typeof value.sha256 !== 'string' || !digestPattern.test(value.sha256)) {
      throw new Error('Ficha de personaje insegura.')
    }
    return { id, name, aliases, sha256: value.sha256 }
  }))
}

function matches(card: SeriesCharacter, selector: string): boolean {
  return card.id === selector || [card.name, ...card.aliases].some(name => normalized(name) === selector)
}

async function cleanup(path: string): Promise<void> {
  // Only remove this call's private, constant-named stage files.
  for (const file of ['card.json', 'reference.png']) {
    await unlink(join(path, file)).catch((error: unknown) => { if (!isMissing(error)) throw error })
  }
  await rmdir(path)
}

/**
 * Commit an exact Qwen-produced PNG and its immutable cast identity.
 * @param workspace - Trusted workspace root from the current authorized session.
 * @param seriesId - Existing or new local series slug; never a path.
 * @param character - User-approved name and optional lookup aliases.
 * @param png - Actual renderer bytes from the local Qwen backend, never a caller-supplied filename.
 * @param signal - Cancels creation before the staged cast record is committed.
 * @returns Stable cast record, reusing an identical previously committed registration.
 */
export async function rememberSeriesCharacter(
  workspace: string, seriesId: string,
  character: { readonly name: string; readonly aliases?: readonly string[] }, png: Buffer, signal?: AbortSignal,
): Promise<SeriesCharacter> {
  signal?.throwIfAborted()
  checkPng(png)
  const bytes = Buffer.from(png)
  const name = label(character.name)
  const aliases = aliasesOf(character.aliases ?? [])
  const keys = [name, ...aliases].map(normalized)
  if (new Set(keys).size !== keys.length) throw new Error('Nombre o alias de personaje repetido.')
  const folder = await seriesFolder(workspace, seriesId, true)
  if (folder === undefined) throw new Error('Falta la carpeta de personajes.')
  if (writing.has(folder)) throw new Error('Ya se está guardando un personaje en esta serie.')
  writing.add(folder)
  try {
    const saved = await cards(folder)
    const record = { id: key(folder, name), name, aliases, sha256: hash(bytes) }
    const conflicts = saved.filter(card => keys.some(alias => matches(card, alias)))
    if (conflicts.length === 1 && JSON.stringify(conflicts[0]) === JSON.stringify(record)) {
      const previous = await recallSeriesCharacter(workspace, seriesId, record.id)
      if (previous !== undefined) return previous.character
    }
    if (conflicts.length > 0) throw new Error('El nombre o alias ya tiene una referencia en esta serie.')
    if (saved.length >= maxRecords) throw new Error('El reparto de la serie excede el límite.')
    const stage = join(folder, '.stage-' + randomUUID())
    await mkdir(stage, { mode: 0o700 })
    let committed = false
    try {
      await writeFile(join(stage, 'reference.png'), bytes, { flag: 'wx', mode: 0o600, ...(signal === undefined ? {} : { signal }) })
      await writeFile(join(stage, 'card.json'), JSON.stringify(record), { flag: 'wx', mode: 0o600, ...(signal === undefined ? {} : { signal }) })
      await safeDirectory(folder)
      signal?.throwIfAborted()
      await rename(stage, join(folder, record.id))
      committed = true
      return record
    } finally {
      if (!committed) await cleanup(stage)
    }
  } finally {
    writing.delete(folder)
  }
}

/**
 * Resolve a character in a workspace without interpreting any selector as a filename.
 * @param workspace - Trusted workspace root from the current authorized session.
 * @param seriesId - Series slug; never a path.
 * @param selector - A cast ID, case-insensitive display name, or registered alias.
 * @returns Validated exact PNG bytes from the selected series, or undefined if absent.
 */
export async function recallSeriesCharacter(workspace: string, seriesId: string, selector: string) {
  const clean = selector.trim()
  const lookup = digestPattern.test(clean.toLowerCase()) ? clean.toLowerCase() : normalized(label(clean))
  const folder = await seriesFolder(workspace, seriesId, false)
  if (folder === undefined) return undefined
  const [character, ambiguous] = (await cards(folder)).filter(card => matches(card, lookup))
  if (ambiguous !== undefined) throw new Error('Nombre o alias de personaje ambiguo.')
  if (character === undefined) return undefined
  const png = await readOwned(join(folder, character.id, 'reference.png'), maxPngBytes)
  checkPng(png)
  if (hash(png) !== character.sha256) throw new Error('Cambió la referencia guardada del personaje.')
  return { character, png }
}

/** Versioned visual sheets reuse the same guarded storage primitives as cast cards.
 * Registration is a draft, not canon. Only an explicit user-approved exact version
 * is eligible for the reference selector; no generated variation changes it. */
export type SeriesVisualKind='character'|'scene'|'object'
export const UNIVERSAL_VISUAL_SCOPE='@universal'
export interface SeriesVisualKey {
  seriesId:string
  kind:SeriesVisualKind
  name:string
  version:string
}
type FrameCropOrigin={
  frameSha:string
  approvalReceiptSha:string
  sourceWidth:number
  sourceHeight:number
  crop:{ x:number;y:number;width:number;height:number }
}
export type SeriesVisualOrigin=
  |{ kind:'qwen-generated' }
  |{ kind:'flux-generated' }
  |{ kind:'approved-reference-transfer';sourceApprovalSha:string }
  |({ kind:'approved-source-frame'|'approved-first-frame-crop' }&FrameCropOrigin)
  |({ kind:'approved-video-frame';masterSha:string;frameIndex:number }&FrameCropOrigin)
export const CHARACTER_VIEW_ROLES=['front','profile-left','profile-right','back','three-quarter-left','three-quarter-right','face-closeup','full-body','expressions','wardrobe'] as const
export type CharacterViewRole=typeof CHARACTER_VIEW_ROLES[number]
function checkCharacterViewRole(role:unknown): asserts role is CharacterViewRole {
  if(typeof role!=='string'||!CHARACTER_VIEW_ROLES.includes(role as CharacterViewRole))
    throw Error('Invalid character view role.')
}
export interface SeriesVisualAsset extends SeriesVisualKey {
  viewRole?:CharacterViewRole
  origin?:SeriesVisualOrigin
  entityId?:string
  id:string
  sha256:string
  derivedFrom?:SeriesVisualKey & { id:string;sha256:string }
}
const visualKinds=['character','scene','object'] as const
function visualKey(input:SeriesVisualKey):SeriesVisualKey {
  if(typeof input.seriesId!=='string'||typeof input.version!=='string'
    ||(input.seriesId!==UNIVERSAL_VISUAL_SCOPE&&!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(input.seriesId))||!visualKinds.includes(input.kind)
    ||!/^[a-z0-9][a-z0-9_-]{0,31}$/u.test(input.version))throw Error('Identidad de referencia visual inválida.')
  return { seriesId:input.seriesId,kind:input.kind,name:label(input.name),version:input.version }
}
function visualId(folder:string,asset:SeriesVisualKey):string {
  return key(folder,asset.name+'@'+asset.version)
}
function visualEntityId(folder:string,asset:SeriesVisualKey):string {
  return key(folder,asset.name)
}
async function visualFolder(workspace:string,asset:SeriesVisualKey,create:boolean){
  return asset.seriesId===UNIVERSAL_VISUAL_SCOPE
    ?guardedVisualFolder(workspace,['.artifacts','visual-assets',asset.kind],create)
    :seriesFolder(workspace,asset.seriesId,create,['visual-assets',asset.kind])
}
function checkVisualOrigin(origin:SeriesVisualOrigin,png:Buffer):void {
  if(!origin||typeof origin!=='object')throw Error('Origen visual inválido.')
  if((origin.kind==='qwen-generated'||origin.kind==='flux-generated')&&Object.keys(origin).length===1)return
  if(origin.kind==='approved-reference-transfer'){
    if(Object.keys(origin).length!==2||!digestPattern.test(origin.sourceApprovalSha))
      throw Error('Origen de traslado visual inválido.')
    return
  }
  if(!['approved-first-frame-crop','approved-source-frame','approved-video-frame'].includes(origin.kind))
    throw Error('Tipo de origen visual inválido.')
  if(origin.kind==='qwen-generated'||origin.kind==='flux-generated'||Object.keys(origin).length!==(origin.kind==='approved-video-frame'?8:6)
    ||!digestPattern.test(origin.frameSha)||!digestPattern.test(origin.approvalReceiptSha)
    ||![origin.sourceWidth,origin.sourceHeight].every(n=>Number.isSafeInteger(n)&&n>0&&n<=8192))
    throw Error('Origen de recorte visual inválido.')
  if(origin.kind==='approved-video-frame'&&(!digestPattern.test(origin.masterSha)
    ||!Number.isSafeInteger(origin.frameIndex)||origin.frameIndex<0||origin.frameIndex>=86_400))
    throw Error('Fotograma de video de origen inválido.')
  const crop=origin.crop
  if(!crop||Object.keys(crop).length!==4||![crop.x,crop.y,crop.width,crop.height].every(Number.isSafeInteger)
    ||crop.x<0||crop.y<0||crop.width<1||crop.height<1
    ||crop.x+crop.width>origin.sourceWidth||crop.y+crop.height>origin.sourceHeight
    ||crop.width!==png.readUInt32BE(16)||crop.height!==png.readUInt32BE(20))
    throw Error('Recorte visual no coincide con la fuente.')
}
async function loadVisual(workspace:string,input:SeriesVisualKey) {
  const asset=visualKey(input),folder=await visualFolder(workspace,asset,false)
  if(!folder)return undefined
  const id=visualId(folder,asset),dir=join(folder,id)
  try{await safeDirectory(dir)}catch(error){if(isMissing(error))return undefined;throw error}
  const raw=JSON.parse((await readOwned(join(dir,'card.json'),8192)).toString('utf8')) as SeriesVisualAsset
  const expected=visualKey(raw)
  if(raw.id!==id||raw.seriesId!==asset.seriesId||raw.kind!==asset.kind||raw.version!==asset.version
    ||normalized(expected.name)!==normalized(asset.name)||!digestPattern.test(raw.sha256)
    ||visualId(folder,expected)!==id
    ||(asset.seriesId===UNIVERSAL_VISUAL_SCOPE?raw.entityId!==visualEntityId(folder,asset):raw.entityId!==undefined))
    throw Error('Ficha visual insegura.')
  const png=await readOwned(join(dir,'reference.png'),maxPngBytes)
  checkPng(png)
  if(hash(png)!==raw.sha256)throw Error('Cambió la referencia visual guardada.')
  const derived=raw.derivedFrom
  if(derived){
    visualKey(derived)
    if(derived.kind!==expected.kind||!digestPattern.test(derived.id)||!digestPattern.test(derived.sha256))
      throw Error('Origen de variante visual inválido.')
  }
  if(raw.viewRole!==undefined){
    checkCharacterViewRole(raw.viewRole)
    if(expected.kind!=='character'||!derived||derived.seriesId!==expected.seriesId||
      normalized(derived.name)!==normalized(expected.name)||derived.version===expected.version||derived.sha256===raw.sha256)
      throw Error('Invalid character view lineage.')
  }
  if(raw.origin!==undefined)checkVisualOrigin(raw.origin,png)
  if(raw.origin?.kind==='approved-reference-transfer'&&derived?.sha256!==raw.sha256)
    throw Error('Traslado visual no coincide con su fuente.')
  const record={ ...expected,id,...(raw.entityId?{ entityId:raw.entityId }:{}),sha256:raw.sha256,
    ...(derived?{ derivedFrom:derived }:{}),...(raw.origin?{ origin:raw.origin }:{}),...(raw.viewRole?{ viewRole:raw.viewRole }:{}) }
  return { asset:record,png,dir }
}
const visualApproval=(asset:SeriesVisualAsset)=>JSON.stringify({
  version:1,source:'explicit-human-approval',assetSha:hash(JSON.stringify(asset)),pngSha:asset.sha256,
})
async function approvedVisual(loaded:{ asset:SeriesVisualAsset;dir:string }):Promise<boolean>{
  try{
    const receipt=(await readOwned(join(loaded.dir,'approved.json'),8192)).toString('utf8')
    if(receipt!==visualApproval(loaded.asset))throw Error('Aprobación visual alterada.')
    return true
  }catch(error){if(isMissing(error))return false;throw error}
}
export async function stageSeriesVisualAsset(workspace:string,input:SeriesVisualKey,png:Buffer,signal?:AbortSignal,
  source?:SeriesVisualAsset,viewRole?:CharacterViewRole,engine:'qwen-generated'|'flux-generated'='qwen-generated'):Promise<SeriesVisualAsset>{
  return await stageVisualAsset(workspace,input,png,signal,source,{ kind:engine },viewRole)
}
async function stageVisualAsset(workspace:string,input:SeriesVisualKey,png:Buffer,signal:AbortSignal|undefined,
  source:SeriesVisualAsset|undefined,origin:SeriesVisualOrigin,viewRole?:CharacterViewRole):Promise<SeriesVisualAsset>{
  signal?.throwIfAborted()
  const asset=visualKey(input)
  checkPng(png)
  checkVisualOrigin(origin,png)
  const bytes=Buffer.from(png),folder=await visualFolder(workspace,asset,true)
  if(!folder)throw Error('Falta biblioteca visual.')
  const approvedSource=source?await recallSeriesVisualAsset(workspace,source):undefined
  if(source&&(!approvedSource||approvedSource.asset.id!==source.id||approvedSource.asset.sha256!==source.sha256
      ||source.kind!==asset.kind))throw Error('No se verificó el origen aprobado de la variante.')
  if(viewRole!==undefined){
    checkCharacterViewRole(viewRole)
    if(asset.kind!=='character'||!approvedSource||approvedSource.asset.viewRole||
      approvedSource.asset.seriesId!==asset.seriesId||normalized(approvedSource.asset.name)!==normalized(asset.name)||
      approvedSource.asset.version===asset.version||approvedSource.asset.sha256===hash(bytes))
      throw Error('Character views require a distinct image derived from the exact approved canonical actor.')
  }
  const derivedFrom=approvedSource?{
    ...visualKey(approvedSource.asset),id:approvedSource.asset.id,sha256:approvedSource.asset.sha256,
  }:undefined
  const entityId=asset.seriesId===UNIVERSAL_VISUAL_SCOPE?visualEntityId(folder,asset):undefined
  const record={ ...asset,id:visualId(folder,asset),...(entityId?{ entityId }:{}),sha256:hash(bytes),
    ...(derivedFrom?{ derivedFrom }:{}),origin,...(viewRole?{ viewRole }:{}) }
  const old=await loadVisual(workspace,asset)
  if(old){
    if(old.asset.sha256===record.sha256&&JSON.stringify(old.asset.derivedFrom)===JSON.stringify(derivedFrom)
      &&JSON.stringify(old.asset.origin)===JSON.stringify(origin)&&old.asset.viewRole===viewRole)return old.asset
    throw Error('Esta versión visual ya existe; usa otra versión.')
  }
  if((await readdir(folder)).filter(name=>digestPattern.test(name)).length>=maxRecords)
    throw Error('La biblioteca visual excede el límite por tipo.')
  if(writing.has(folder))throw Error('Ya se está guardando una referencia visual.')
  writing.add(folder)
  try{
    const stage=join(folder,'.stage-'+randomUUID())
    await mkdir(stage,{ mode:0o700 })
    let committed=false
    try{
      await writeFile(join(stage,'reference.png'),bytes,{ flag:'wx',mode:0o600,...(signal?{ signal }:{}) })
      await writeFile(join(stage,'card.json'),JSON.stringify(record),{ flag:'wx',mode:0o600,...(signal?{ signal }:{}) })
      await safeDirectory(folder)
      signal?.throwIfAborted()
      await rename(stage,join(folder,record.id))
      committed=true
      return record
    }finally{if(!committed)await cleanup(stage)}
  }finally{writing.delete(folder)}
}
/** Caller must have verified current explicit human approval of this exact draft.
 * This does not certify model-generated art by itself. */
export async function approveSeriesVisualAsset(workspace:string,input:SeriesVisualKey,expectedSha:string,signal?:AbortSignal) {
  signal?.throwIfAborted()
  const loaded=await loadVisual(workspace,input)
  if(!loaded||!digestPattern.test(expectedSha)||loaded.asset.sha256!==expectedSha)
    throw Error('La aprobación requiere la versión y SHA exactos de la referencia.')
  if(!await approvedVisual(loaded)){
    await safeDirectory(loaded.dir)
    signal?.throwIfAborted()
    try{await writeFile(join(loaded.dir,'approved.json'),visualApproval(loaded.asset),{ flag:'wx',mode:0o600 })}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
    if(!await approvedVisual(loaded))throw Error('No se pudo verificar la aprobación visual.')
  }
  return { asset:loaded.asset,png:loaded.png }
}
export async function readSeriesVisualDraft(workspace:string,input:SeriesVisualKey) {
  const loaded=await loadVisual(workspace,input)
  if(!loaded)return undefined
  return { asset:loaded.asset,png:loaded.png,approved:await approvedVisual(loaded) }
}
export async function recallSeriesVisualAsset(workspace:string,input:SeriesVisualKey) {
  const loaded=await loadVisual(workspace,input)
  if(!loaded||!await approvedVisual(loaded))return undefined
  return { asset:loaded.asset,png:loaded.png }
}
/** Explicit source series and/or immutable version, never search every series
 * by an ambiguous display name. Legacy local character aliases stay intact. */
export function parseSeriesCastSelector(seriesId:string,selector:string) {
  if(typeof selector!=='string'||selector.length>218)throw Error('Selector de personaje inválido.')
  const parts=selector.split('::')
  if(parts.length>2)throw Error('Referencia de serie ambigua.')
  const origin=parts.length===2?parts[0]:seriesId,qualified=parts.at(-1)
  if(origin===undefined||qualified===undefined)throw Error('Selector de personaje inválido.')
  if(origin!==UNIVERSAL_VISUAL_SCOPE&&!/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(origin))throw Error('Serie de origen inválida.')
  const versionParts=qualified.split('@')
  if(versionParts.length>2)throw Error('Versión de personaje ambigua.')
  const name=versionParts[0]?.trim()??'',version=versionParts[1]
  if(version!==undefined)visualKey({ seriesId:origin,kind:'character',name,version })
  else if(!digestPattern.test(name.toLowerCase()))label(name)
  return { origin,name,...(version===undefined?{}:{ version }) }
}
export async function recallSeriesCastReference(workspace:string,seriesId:string,selector:string){
  const { origin,name,version }=parseSeriesCastSelector(seriesId,selector)
  if(version===undefined){
    if(origin!==seriesId)throw Error('La reutilización entre series requiere una versión visual aprobada explícita.')
    return recallSeriesCharacter(workspace,origin,name)
  }
  const stored=await recallSeriesVisualAsset(workspace,{ seriesId:origin,kind:'character',name,version })
  return stored?{ character:{ id:stored.asset.id,name:stored.asset.name,aliases:[],sha256:stored.asset.sha256 },png:stored.png }:undefined
}

export type SeriesVisualCropProof={
  sourceFrame:Buffer
  sourceApprovalReceipt:Buffer
  crop:{ x:number;y:number;width:number;height:number }
}&({ sourceKind:'approved-source-frame' }|{ sourceKind:'approved-video-frame';masterSha:string;frameIndex:number })
export interface SeriesVisualCropWitness {
  sourceFrame:Buffer
  cropPng:Buffer
  sourceApprovalReceipt:Buffer
  origin:Exclude<SeriesVisualOrigin,{ kind:'qwen-generated'|'flux-generated' }>
}
/** A source frame crop is not a Qwen generation. The trusted Host must verify
 * the human approval receipt and exact decoded-pixel crop before registration.
 * Nothing in this API accepts a filename or an untrusted model assertion. */
export async function stageSeriesVisualSourceCrop(workspace:string,input:SeriesVisualKey,png:Buffer,
  proof:SeriesVisualCropProof,verifyTrustedCrop:(witness:SeriesVisualCropWitness)=>Promise<boolean>,
  signal?:AbortSignal):Promise<SeriesVisualAsset> {
  signal?.throwIfAborted()
  if(!Buffer.isBuffer(proof.sourceApprovalReceipt)||proof.sourceApprovalReceipt.length<1
    ||proof.sourceApprovalReceipt.length>64_000)throw Error('Recibo de aprobación de referencia inválido.')
  checkPng(proof.sourceFrame);checkPng(png)
  const sourceFrame=Buffer.from(proof.sourceFrame),cropPng=Buffer.from(png)
  const receipt=Buffer.from(proof.sourceApprovalReceipt),crop={ ...proof.crop }
  const frame={ frameSha:hash(sourceFrame),approvalReceiptSha:hash(receipt),
    sourceWidth:sourceFrame.readUInt32BE(16),sourceHeight:sourceFrame.readUInt32BE(20),crop }
  if(proof.sourceKind!=='approved-source-frame'&&proof.sourceKind!=='approved-video-frame')
    throw Error('Tipo de fuente visual inválido.')
  const origin:Exclude<SeriesVisualOrigin,{ kind:'qwen-generated'|'flux-generated' }>=proof.sourceKind==='approved-video-frame'
    ?{ ...frame,kind:proof.sourceKind,masterSha:proof.masterSha,frameIndex:proof.frameIndex }
    :{ ...frame,kind:proof.sourceKind }
  checkVisualOrigin(origin,cropPng)
  if(!await verifyTrustedCrop({ sourceFrame:Buffer.from(sourceFrame),cropPng:Buffer.from(cropPng),
    sourceApprovalReceipt:Buffer.from(receipt),origin:structuredClone(origin) }))
    throw Error('No se verificó la aprobación de la fuente y el recorte exacto.')
  signal?.throwIfAborted()
  return await stageVisualAsset(workspace,input,cropPng,signal,undefined,origin)
}

export type SeriesArtSelection=SeriesVisualKey & { kind:'scene'|'object';ordinal:number }
export interface SeriesArtReference{
  kind:'scene'|'object'
  name:string
  png:Buffer
  seriesId:string
  version:string
  sha256:string
  ordinal:number
}
export function parseSeriesArtSelections(raw:unknown,total=240):SeriesArtSelection[]|undefined {
  if(raw===undefined)return undefined
  if(!Array.isArray(raw)||raw.length<1||raw.length>6)throw Error('Selecciona hasta seis referencias visuales aprobadas.')
  const selections=raw.map((value)=>{
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==5
      ||!['kind','name','version','ordinal'].every(k=>Object.hasOwn(value,k))
      ||(Object.hasOwn(value,'scope')===Object.hasOwn(value,'seriesId')))throw Error('Selector visual inválido.')
    const source=value as SeriesVisualKey & { scope?:unknown }
    if(source.scope!==undefined&&source.scope!=='universal')throw Error('Ámbito visual inválido.')
    const key=visualKey({ ...source,seriesId:source.scope==='universal'?UNIVERSAL_VISUAL_SCOPE:source.seriesId })
    if(key.kind==='character')throw Error('Usa characters para personajes; no son referencias de escena u objeto.')
    const ordinal=(value as { ordinal:unknown }).ordinal
    if(typeof ordinal!=='number'||!Number.isSafeInteger(ordinal)||ordinal<1||ordinal>total)throw Error('Toma de referencia inválida.')
    return { ...key,kind:key.kind,ordinal }
  })
  if(selections.some(s=>selections.filter(t=>t.ordinal===s.ordinal).length>3
    ||selections.filter(t=>t.ordinal===s.ordinal&&t.kind==='scene').length>1)
    ||new Set(selections.map(s=>s.ordinal+'|'+s.kind+'|'+normalized(s.name))).size!==selections.length)
    throw Error('No dupliques escenas u objetos en la referencia inicial.')
  return selections
}
export async function resolveSeriesArtReferences(workspace:string,selections:readonly SeriesArtSelection[]|undefined)
  :Promise<SeriesArtReference[]|undefined>{
  if(selections===undefined)return undefined
  const checked=parseSeriesArtSelections(selections)
  if(!checked)return undefined
  const result:SeriesArtReference[]=[]
  let bytes=0
  for(const key of checked){
    const asset=await recallSeriesVisualAsset(workspace,key)
    if(!asset)throw Error('Referencia visual no aprobada o ausente: '+key.name+' '+key.version)
    bytes+=asset.png.length
    if(bytes>maxPngBytes)throw Error('Las referencias visuales superan el presupuesto local de imágenes.')
    result.push({ kind:key.kind,name:asset.asset.name,png:asset.png,seriesId:key.seriesId,
      version:key.version,sha256:asset.asset.sha256,ordinal:key.ordinal })
  }
  return result
}

/** Read-only bounded catalog of the existing universal registry. "approved-record"
 * means the approval receipt matches; the exact PNG is re-hashed on selection. */
export async function listUniversalVisualAssets(workspace:string,query='',kind?:SeriesVisualKind) {
  if(typeof query!=='string'||query.length>120||(kind!==undefined&&!visualKinds.includes(kind)))
    throw Error('Consulta visual inválida.')
  const found:{
    entityId:string
    id:string
    kind:SeriesVisualKind
    name:string
    version:string
    sha256:string
    status:'approved-record'|'draft'
    viewRole?:CharacterViewRole
    baseVersion?:string
  }[]=[]
  for(const role of kind?[kind]:visualKinds){
    const folder=await visualFolder(workspace,{ seriesId:UNIVERSAL_VISUAL_SCOPE,kind:role,name:'catalog',version:'v1' },false)
    if(!folder)continue
    const ids=(await readdir(folder)).filter(id=>digestPattern.test(id))
    if(ids.length>maxRecords)throw Error('La biblioteca visual excede el límite.')
    for(const id of ids){
      const dir=join(folder,id)
      await safeDirectory(dir)
      const raw=JSON.parse((await readOwned(join(dir,'card.json'),8192)).toString('utf8')) as SeriesVisualAsset
      const asset=visualKey(raw)
      if(asset.seriesId!==UNIVERSAL_VISUAL_SCOPE||asset.kind!==role||raw.id!==id||id!==visualId(folder,asset)
        ||raw.entityId!==visualEntityId(folder,asset)||!digestPattern.test(raw.sha256))throw Error('Ficha universal insegura.')
      if(query.trim()&&!normalized(asset.name).includes(normalized(query.trim())))continue
      if(raw.viewRole!==undefined){
        checkCharacterViewRole(raw.viewRole)
        const checked=await loadVisual(workspace,asset)
        if(!checked)throw Error('Character view absent.')
        const base=raw.derivedFrom?await recallSeriesVisualAsset(workspace,raw.derivedFrom):undefined
        if(!base||base.asset.viewRole||base.asset.id!==raw.derivedFrom?.id||base.asset.sha256!==raw.derivedFrom?.sha256)
          throw Error('Character view canonical source changed.')
      }
      const approved=await approvedVisual({ asset:raw,dir })
      found.push({ entityId:raw.entityId,id:raw.id,kind:role,name:asset.name,version:asset.version,sha256:raw.sha256,
        status:approved?'approved-record':'draft',...(raw.viewRole&&raw.derivedFrom?{ viewRole:raw.viewRole,baseVersion:raw.derivedFrom.version }:{}) })
    }
  }
  const sorted=found.sort((a,b)=>a.kind.localeCompare(b.kind)||a.name.localeCompare(b.name)||a.version.localeCompare(b.version))
  return { scope:'universal' as const,total:sorted.length,references:sorted.slice(0,64),truncated:sorted.length>64 }
}
/** Only already-approved exact bytes are transferred. The caller must have
 * current user authorization to register this identical reference globally. */
export async function transferApprovedVisualToUniversal(workspace:string,source:SeriesVisualKey,
  target:SeriesVisualKey,signal?:AbortSignal) {
  if(target.seriesId!==UNIVERSAL_VISUAL_SCOPE||source.seriesId===UNIVERSAL_VISUAL_SCOPE
    ||source.kind!==target.kind||normalized(source.name)!==normalized(target.name))
    throw Error('Traslado universal inválido: conserva identidad y tipo de la fuente.')
  const original=await recallSeriesVisualAsset(workspace,source)
  if(!original)throw Error('Solo puede trasladarse una versión previamente aprobada.')
  const item=await stageVisualAsset(workspace,target,original.png,signal,original.asset,{
    kind:'approved-reference-transfer',sourceApprovalSha:hash(visualApproval(original.asset)),
  })
  return await approveSeriesVisualAsset(workspace,target,item.sha256,signal)
}
export interface UniversalActorSelection {
  scope:'universal'
  name:string
  version:string
  entityId?:string
}
export function parseUniversalActorSelections(raw:unknown):UniversalActorSelection[]|undefined {
  if(raw===undefined)return undefined
  if(!Array.isArray(raw)||raw.length<1||raw.length>2)throw Error('Selecciona uno o dos actores universales aprobados.')
  const result=raw.map((value)=>{
    if(!value||typeof value!=='object'||Array.isArray(value)
      ||Object.keys(value).some(k=>!['scope','name','version','entityId'].includes(k))
      ||value.scope!=='universal'||(value.entityId!==undefined&&(typeof value.entityId!=='string'||!digestPattern.test(value.entityId))))
      throw Error('Selector de actor universal inválido.')
    const key=visualKey({ seriesId:UNIVERSAL_VISUAL_SCOPE,kind:'character',name:value.name,version:value.version })
    return { scope:'universal' as const,name:key.name,version:key.version,...(value.entityId?{ entityId:value.entityId }:{}) }
  })
  if(new Set(result.map(r=>normalized(r.name))).size!==result.length)throw Error('No repitas un actor universal.')
  return result
}
/** A new production may delegate casting to the director. Resolve only exact approved
 * versions in this workspace; multiple approved versions require the catalog identity. */
export async function validateUniversalCreativeActorSelections(workspace:string,selectors:readonly UniversalActorSelection[]){
  for(const actor of selectors){
    const catalog=await listUniversalVisualAssets(workspace,actor.name,'character')
    const matches=catalog.references.filter(r=>r.status==='approved-record'&&!r.viewRole&&normalized(r.name)===normalized(actor.name))
    const exact=matches.find(r=>r.version===actor.version)
    if(catalog.truncated||!exact||(actor.entityId!==undefined&&actor.entityId!==exact.entityId)
      ||(matches.length>1&&actor.entityId===undefined))
      throw Error('Selecciona el actor universal aprobado con nombre, versión e identidad exactos del catálogo.')
  }
}
export async function resolveUniversalActorReferences(workspace:string,selectors:readonly UniversalActorSelection[]|undefined) {
  if(!selectors)return undefined
  const selection=parseUniversalActorSelections(selectors)
  if(!selection)return undefined
  const result:{ name:string;png:Buffer }[]=[]
  let bytes=0
  for(const item of selection){
    const ref=await recallSeriesVisualAsset(workspace,{
      seriesId:UNIVERSAL_VISUAL_SCOPE,kind:'character',name:item.name,version:item.version,
    })
    if(!ref||ref.asset.viewRole||(item.entityId!==undefined&&ref.asset.entityId!==item.entityId))
      throw Error('Actor universal no aprobado o identidad distinta.')
    bytes+=ref.png.length
    if(bytes>maxPngBytes)throw Error('Los actores universales exceden el presupuesto de imágenes.')
    result.push({ name:ref.asset.name,png:ref.png })
  }
  return result
}
