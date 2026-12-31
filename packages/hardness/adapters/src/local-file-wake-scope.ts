/** Exact-path, metadata-only filesystem observation; never reads file contents. */
import { createHash } from 'node:crypto'
import { lstat,realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { isAbsolute,join,resolve } from 'node:path'

/** Canonical path and physical root identity captured at owner consent. */
export interface LocalFileScope {
  readonly root:string
  readonly rootIdentity:string
  readonly relativePath:string
}
/** Content-free current state, including a digest of filesystem metadata only. */
export type LocalFileObservation={ readonly state:'absent' }|{ readonly state:'present';readonly signature:string;readonly bytes:string }
/** Only observed changes may cause a notification. */
export type LocalFileChange='created'|'modified'|'deleted'
const devices=/^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3]|conin\$|conout\$)$/iu
function components(input:string):string[]{
  if(typeof input!=='string'||input.length>1024||!input||isAbsolute(input)||/^[\\/]|[\p{Cc}\p{Cf}:*?<>|`"]/u.test(input))throw Error('Specify a relative file in the approved workspace')
  const parts=input.split(/[\\/]/u)
  if(parts.some(part=>!part||part==='.'||part==='..'||/[. ]$/u.test(part)||devices.test((part.split('.')[0]??'').trimEnd())))throw Error('Unsafe local file path')
  return parts
}
/**
 * Validate an exact relative path without touching the filesystem.
 * @param input - Relative filename to authorize.
 * @returns Normalized relative filename.
 */
export function normalizeLocalFileRelativePath(input:string):string{return components(input).join('/')}
function key(path:string):string{return process.platform==='win32'?resolve(path).toLowerCase():resolve(path)}
function physicalIdentity(entry:{ dev:bigint;ino:bigint }):string{return String(entry.dev)+':'+String(entry.ino)}
function missing(error:unknown):boolean{return typeof error==='object'&&error!==null&&'code' in error&&error.code==='ENOENT'}
/** Authorize only one exact file path within a canonical existing workspace.
 * @param workspace - Owner-selected workspace root.
 * @param relativePath - Explicit relative file path, never a directory or wildcard.
 * @returns Scope that must be bound to the same owner conversation.
 */
export async function authorizeLocalFileScope(workspace:string,relativePath:string):Promise<LocalFileScope>{
  if(!isAbsolute(workspace)||/^[\\/]{2}/u.test(workspace))throw Error('An absolute local workspace root is required')
  const parts=components(relativePath),root=await realpath(workspace),entry=await lstat(root,{ bigint:true })
  if(!entry.isDirectory()||entry.isSymbolicLink()||key(root)!==key(workspace))throw Error('Approved workspace is not a regular directory')
  const scope:LocalFileScope={ root,rootIdentity:physicalIdentity(entry),relativePath:parts.join('/') }
  await sampleLocalFile(scope)
  return scope
}
/** Sample exact authorized path metadata. Reject new junctions/symlinks or replacement of the approved root.
 * @param scope - Previously authorized exact file scope.
 * @returns Metadata-only observation, not an assertion about file contents.
 */
export async function sampleLocalFile(scope:LocalFileScope):Promise<LocalFileObservation>{
  const parts=components(scope.relativePath)
  if(!isAbsolute(scope.root)||key(await realpath(scope.root))!==key(scope.root))throw Error('Approved workspace changed')
  const root=await lstat(scope.root,{ bigint:true })
  if(!root.isDirectory()||root.isSymbolicLink()||physicalIdentity(root)!==scope.rootIdentity)throw Error('Approved workspace identity changed')
  let parent=scope.root
  for(const part of parts.slice(0,-1)){
    const next=join(parent,part),entry=await lstat(next,{ bigint:true })
    if(!entry.isDirectory()||entry.isSymbolicLink()||key(await realpath(next))!==key(next))throw Error('File parent changed or is not a regular directory')
    parent=next
  }
  const last=parts.at(-1)
  if(last===undefined)throw Error('Missing file name')
  const candidate=join(parent,last)
  let entry:BigIntStats
  try{entry=await lstat(candidate,{ bigint:true })}catch(error){
    if(!missing(error))throw error
    if(key(await realpath(parent))!==key(parent))throw Error('File parent changed during observation')
    return { state:'absent' }
  }
  if(!entry.isFile()||entry.isSymbolicLink()||key(await realpath(candidate))!==key(candidate))throw Error('Path is not the exact authorized regular file')
  // lstat BigInt timestamps and inode/size are metadata; neither open nor hash file contents.
  const signature=createHash('sha256').update([entry.dev,entry.ino,entry.size,entry.mtimeNs,entry.ctimeNs].map(String).join(':')).digest('hex')
  return { state:'present',signature,bytes:String(entry.size) }
}
/** Classify only a new observed metadata transition, with no invented events.
 * @param before - Prior confirmed baseline.
 * @param after - New metadata observation.
 * @returns Change kind, or undefined when there is no observed change.
 */
export function localFileChange(before:LocalFileObservation,after:LocalFileObservation):LocalFileChange|undefined{
  if(before.state==='absent')return after.state==='present'?'created':undefined
  if(after.state==='absent')return 'deleted'
  return before.signature===after.signature?undefined:'modified'
}
