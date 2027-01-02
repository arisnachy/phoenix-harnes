import { createHash } from 'node:crypto'

export interface MobileMediaRef {
  attachmentId:string
  mediaType:string
  bytes:number
  name:string
  width?:number
  height?:number
  artifactMime?:string
}
const MOBILE_MEDIA_MAX=32*1024*1024
const chunkBytes=256*1024
// Attachment receipts carry opaque bytes. Only native rendering has a format allowlist.
const safeMime=/^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/u

function record(v:unknown):v is Record<string,unknown> {return !!v&&typeof v==='object'&&!Array.isArray(v)}
function mediaRef(v:unknown):MobileMediaRef|undefined {
  if(!record(v))return undefined
  const { attachmentId,mediaType,bytes,width,height }=v
  if(typeof attachmentId!=='string'||!/^sha256:[0-9a-f]{64}$/u.test(attachmentId)||typeof mediaType!=='string'||!safeMime.test(mediaType)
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
  return verifiedChunk(ref,bytes,offset)
}
function verifiedChunk(ref:MobileMediaRef,bytes:Uint8Array,offset:number){
  const part=bytes.subarray(offset,Math.min(ref.bytes,offset+chunkBytes))
  return { status:'attachment',mediaType:ref.mediaType,name:ref.name,bytes:ref.bytes,offset,
    base64:Buffer.from(part).toString('base64'),next:offset+part.byteLength<ref.bytes?offset+part.byteLength:null }
}
/** Native web previews are content-addressed receipts derived from the exact
 * visible tool result, not arbitrary URLs, paths, model arguments or metadata. */
export interface MobileWebArtifact { readonly ref:MobileMediaRef; readonly html:string; readonly title:string }
const websiteMime='application/vnd.phoenix.website+html'
const canvasMime='application/vnd.phoenix.canvas+html'
const maxWebBytes=16*1024*1024
const webReceipts=new WeakMap<object,MobileMediaRef>()

/**
 * Identify only successful native website/Canvas results correlated to their
 * actual call in this session. The call itself need not appear in the surface.
 * @param events - Accepted session event snapshot.
 * @param visible - Exact public surface sequence set.
 * @returns Content-addressed previews by visible result sequence.
 */
export function webArtifactsForSession(events:readonly unknown[],visible:ReadonlySet<number>):Map<number,MobileWebArtifact>{
  const calls=new Map<number,Record<string,unknown>>()
  for(const event of events){
    if(record(event)&&event.type==='tool/call'&&typeof event.seq==='number'&&record(event.data))
      calls.set(event.seq,event.data)
  }
  const out=new Map<number,MobileWebArtifact>()
  for(const event of events){
    if(!record(event)||event.type!=='tool/result'||typeof event.seq!=='number'||!visible.has(event.seq)||!record(event.data))continue
    const d=event.data
    if(d.error||!record(d.message)||!record(d.message.source)||d.message.source.kind!=='tool'
      ||!Array.isArray(d.message.content)||d.message.content.length!==1)continue
    const result:unknown=d.message.content[0]
    if(!record(result)||result.type!=='tool-result'||result.isError!==false||!record(d.meta)||!record(d.meta.artifact))continue
    if(!Array.isArray(event.sourceEventSeqs)||event.sourceEventSeqs.length!==1)continue
    const sourceSeq:unknown=event.sourceEventSeqs[0]
    if(typeof sourceSeq!=='number'||sourceSeq>=event.seq)continue
    const call=calls.get(sourceSeq)
    const callId=d.message.source.callId
    if(!call||typeof callId!=='string'||!callId||call.callId!==callId||result.toolCallId!==callId)continue
    const { id,mime,title,data,executable }=d.meta.artifact
    if(typeof executable!=='boolean'||typeof title!=='string'||!title.trim()||title.length>240||typeof data!=='string'||!data.trim())continue
    if(mime!==websiteMime&&mime!==canvasMime)continue
    if(!(call.name==='phoenix_canvas'&&id==='phoenix-canvas:'+callId&&(mime===websiteMime||mime===canvasMime)
      ||call.name==='phoenix_website_preview'&&id==='phoenix-website:'+callId&&mime===websiteMime))continue
    if(data.length>maxWebBytes)continue
    // Session events are deeply frozen. Never cache mutable fixture/input rows.
    const cached=Object.isFrozen(event)&&Object.isFrozen(d.meta.artifact)?webReceipts.get(event):undefined
    const bytes=cached?.bytes??Buffer.byteLength(data)
    if(bytes>maxWebBytes)continue
    const ref=cached??Object.freeze({
      attachmentId:'sha256:'+createHash('sha256').update(data).digest('hex'),
      mediaType:'text/html',artifactMime:mime,bytes,
      name:title.replace(/[\\/\u0000-\u001f]/gu,'_').slice(0,110)+'.html',
    })
    if(Object.isFrozen(event)&&Object.isFrozen(d.meta.artifact))webReceipts.set(event,ref)
    out.set(event.seq,{ ref,html:data,title })
  }
  return out
}

/** One ephemeral verified transfer. No unbounded cache or disk writes.
 * @param web - Exact admitted result from the current authorized surface.
 * @param offset - Requested byte offset.
 * @param previous - Optional byte buffer previously verified against this same receipt object.
 * @returns Chunk response and bounded continuation cache, only until the final piece.
 */
export function readWebChunk(web:MobileWebArtifact,offset:number,previous?:{ ref:MobileMediaRef;bytes:Buffer }){
  const ref=web.ref
  if(!Number.isSafeInteger(offset)||offset<0||offset>=ref.bytes)throw Error('Attachment unavailable')
  const cached=previous?.ref===ref?previous:undefined
  const stored=cached??{ ref,bytes:Buffer.from(web.html) }
  if(!cached&&(stored.bytes.byteLength!==ref.bytes||'sha256:'+createHash('sha256').update(stored.bytes).digest('hex')!==ref.attachmentId))
    throw Error('Attachment integrity')
  const reply=verifiedChunk(ref,stored.bytes,offset)
  return { reply,continuation:reply.next===null?undefined:stored }
}
