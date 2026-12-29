import { createHash } from 'node:crypto'

export interface MobileMediaRef {
  attachmentId:string
  mediaType:string
  bytes:number
  name:string
  width?:number
  height?:number
}
export const MOBILE_MEDIA_MAX=32*1024*1024
const chunkBytes=256*1024
const allowed = new Set([
  'image/png','image/jpeg','image/webp','image/gif','audio/wav','audio/mpeg','audio/ogg','audio/mp4',
  'video/mp4','video/webm','application/pdf','text/plain','application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
])

function record(v:unknown):v is Record<string,unknown> {return !!v&&typeof v==='object'&&!Array.isArray(v)}
function mediaRef(v:unknown):MobileMediaRef|undefined {
  if(!record(v))return undefined
  const { attachmentId,mediaType,bytes,width,height }=v
  if(typeof attachmentId!=='string'||!/^sha256:[0-9a-f]{64}$/u.test(attachmentId)||typeof mediaType!=='string'||!allowed.has(mediaType)
    ||typeof bytes!=='number'||!Number.isSafeInteger(bytes)||bytes<=0||bytes>MOBILE_MEDIA_MAX)return undefined
  const name=typeof v.name==='string'?v.name.replace(/[\\/\u0000-\u001f]/gu,'_').slice(0,120):'Adjunto'
  return { attachmentId,mediaType,bytes,name,...(typeof width==='number'&&Number.isSafeInteger(width)&&width>0&&width<=16384&&
    typeof height==='number'&&Number.isSafeInteger(height)&&height>0&&height<=16384?{ width,height }:{}) }
}
function blockMedia(blocks:unknown):MobileMediaRef[] {
  return Array.isArray(blocks)?blocks.flatMap((block:unknown)=>{
    if(!record(block)||!['image','file'].includes(String(block.type)))return []
    const ref=mediaRef(block.attachment);return ref?[ref]:[]
  }):[]
}
/** Never accepts supplied paths or arbitrary attachment IDs: only actual visible receipts. */
export function mediaForSession(events:readonly unknown[],visible:ReadonlySet<number>):Map<string,MobileMediaRef>{
  const out=new Map<string,MobileMediaRef>()
  for(const event of events) {
    if(!record(event)||typeof event.seq!=='number'||!visible.has(event.seq)||!record(event.data))continue
    const d=event.data
    let refs:MobileMediaRef[]=[]
    if(event.type==='user/message'&&record(d.source)&&d.source.kind==='user'){
      refs=blockMedia(d.content)
      const note=mediaRef(d.source.voiceNote)
      if(note?.mediaType==='audio/wav')refs.push(note)
    }
    if(event.type==='assistant/message'&&record(d.message))refs=blockMedia(d.message.content)
    if(event.type==='tool/result'&&!d.error&&record(d.message)&&Array.isArray(d.message.content)){
      refs=d.message.content.flatMap((block:unknown)=>record(block)&&block.type==='tool-result'&&!block.isError?blockMedia(block.content):[])
    }
    for(const ref of refs)out.set(ref.attachmentId,ref)
  }
  return out
}
export type ReadMedia=(ref:MobileMediaRef)=>Promise<Uint8Array>
export async function readMediaChunk(media:ReadonlyMap<string,MobileMediaRef>,id:string,offset:number,read:ReadMedia) {
  const ref=media.get(id)
  if(!ref||!Number.isSafeInteger(offset)||offset<0||offset>=ref.bytes)throw Error('Attachment unavailable')
  const bytes=await read(ref)
  if(bytes.byteLength!==ref.bytes||'sha256:'+createHash('sha256').update(bytes).digest('hex')!==ref.attachmentId)throw Error('Attachment integrity')
  const part=bytes.subarray(offset,Math.min(ref.bytes,offset+chunkBytes))
  return { status:'attachment',mediaType:ref.mediaType,name:ref.name,bytes:ref.bytes,offset,
    base64:Buffer.from(part).toString('base64'),next:offset+part.byteLength<ref.bytes?offset+part.byteLength:null }
}
