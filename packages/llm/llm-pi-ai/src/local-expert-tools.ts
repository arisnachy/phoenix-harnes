import type { Context } from '@phoenix-ai/cordis'
import type { AttachmentStore,FileAttachmentRef,ImageAttachmentRef } from '@phoenix-ai/dsh-attachment'
import type { ContentBlock } from '@phoenix-ai/dsh-llm'
import { createHash,randomInt } from 'node:crypto'

type EventLike={ type:string;data:unknown }
type Execution={
  signal:AbortSignal
  agent?:{ options:{ provider?:string };session?:{ events?:readonly EventLike[];requestContext?:()=>{ provider?:string }|undefined } }
}
type ToolValue={ text:string;attachment?:FileAttachmentRef }
type ToolDefinition={
  name:string
  description:string
  parameters:object
  timeoutMs:number
  output:{ schema:object;render:(args:unknown,value:unknown)=>ContentBlock[] }
  execute:(raw:unknown,exec:Execution)=>Promise<ToolValue> }
type Runtime={ tools:{ register(d:ToolDefinition):unknown };attachments:AttachmentStore }
type HostResult={ kind:'medical';text:string;medicalUse:string;outputHash:string }
  |{ kind:'segment';mask:Buffer;receipt:unknown;outputHash:string }
  |{ kind:'ecg';result:unknown;report:Buffer;outputHash:string }
  |{ kind:'ecg-image';result:unknown;report:Buffer;outputHash:string }
  |{ kind:'music';audio:Buffer;receipt:unknown;outputHash:string }
type ExpertBridge={
  localExpertStatus(signal:AbortSignal):Promise<unknown>
  executeLocalExpert(call:unknown,signal:AbortSignal):Promise<HostResult>
}
const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const validRef=(a:unknown):boolean=>object(a)&&typeof a['attachmentId']==='string'&&/^(?:sha256:[a-f0-9]{64}|[A-Za-z0-9_-]{1,128})$/.test(a['attachmentId'])
  &&typeof a['mediaType']==='string'&&typeof a['bytes']==='number'&&Number.isSafeInteger(a['bytes'])&&a['bytes']>0
/** Only the latest actual user message inside this turn; not a stale image, file path, assistant attachment or tool result. */
export function currentExpertReferences(events:readonly EventLike[]) {
  for(let i=events.length-1;i>=0;i--){
    const event=events[i]
    if(event?.type==='turn/start') break
    if(event?.type!=='user/message'||!object(event.data)||!object(event.data['source'])||event.data['source']['kind']!=='user') continue
    const blocks=event.data['content']
    if(!Array.isArray(blocks)) break
    const images:ImageAttachmentRef[]=[]
    const files:FileAttachmentRef[]=[]
    for(const b of blocks as ContentBlock[]){
      if(b.type==='image'&&validRef(b.attachment)&&b.attachment.name!=='referencia-original-del-usuario.webp') images.push(b.attachment)
      if(b.type==='file'&&validRef(b.attachment)) files.push(b.attachment)
    }
    return { images,files }
  }
  return { images:[],files:[] }
}
function onlyLocal(exec:Execution):void {
  exec.signal.throwIfAborted()
  const route=exec.agent?.session?.requestContext?.()?.provider
  if(exec.agent?.options.provider!=='phoenix-local'||(route!==undefined&&route!=='phoenix-local')) {
    throw Error('Los expertos requieren PHOENIX Local; no se envían datos clínicos o de producción a la nube.')
  }
  if(!exec.agent.session?.events) throw Error('Se requiere un turno local autorizado.')
}
function bridge(ctx:Context):ExpertBridge {
  const h=(ctx.get as (key:string)=>unknown)('pluginInventory') as Partial<ExpertBridge>|undefined
  if(typeof h?.localExpertStatus!=='function'||typeof h.executeLocalExpert!=='function') throw Error('Host de expertos locales no disponible.')
  return h as ExpertBridge
}
function args(raw:unknown):Record<string,unknown>{if(!object(raw)) throw Error('Solicitud de experto inválida.');return raw}
function locale(raw:Record<string,unknown>):string {
  const l=raw['locale']??'es-DO'
  if(typeof l!=='string'||!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(l)) throw Error('Idioma inválido.')
  return l
}
const schema=(properties:Record<string,unknown>,required:string[]=[])=>({ type:'object',additionalProperties:false,properties,required })
const textField={ type:'string' }
const localeField={ type:'string',description:'Idioma de la respuesta; respeta el idioma solicitado.' }
const output={ schema:{ type:'object',properties:{ text:{ type:'string' },attachment:{ type:'object' } },required:['text'] },
  render:(_args:unknown,value:unknown):ContentBlock[]=>{
    const v=value as ToolValue
    return [{ type:'text',text:v.text },...(v.attachment?[{ type:'file' as const,attachment:v.attachment }]:[])]
  } }
async function readExactFile(store:AttachmentStore,ref:FileAttachmentRef,max:number,signal:AbortSignal):Promise<Buffer>{
  if(ref.bytes>max) throw Error('El archivo excede el presupuesto local de este experto.')
  const stored=await store.readFile(ref,signal)
  if(stored.ref.attachmentId!==ref.attachmentId||stored.ref.mediaType!==ref.mediaType||stored.data.byteLength!==ref.bytes) throw Error('Adjunto no coincide.')
  return Buffer.from(stored.data)
}
function decodeUtf8(bytes:Buffer):string{return new TextDecoder('utf-8',{ fatal:true }).decode(bytes)}
function current(exec:Execution){return currentExpertReferences(exec.agent?.session?.events??[])}

/** Register under the same local provider tool runtime as FLUX/H3. All execution remains Host-owned. */
export function installLocalExpertTools(ctx:Context,platform:NodeJS.Platform=process.platform):void {
  if(platform!=='win32') return
  const runtime=ctx as unknown as Runtime
  function register(d:Omit<ToolDefinition,'output'>){runtime.tools.register({ ...d,output })}
  register({ name:'local_expert_status',description:'Estado real de expertos: PULSE-7B, TotalSegmentator y ACE-Step. No carga modelos; verifica la calificación local.',
    parameters:schema({}),timeoutMs:60_000,async execute(_raw,exec){
      onlyLocal(exec);return { text:JSON.stringify(await bridge(ctx).localExpertStatus(exec.signal)) }
    } })
  register({ name:'local_ecg_expert',description:'Analiza con PULSE-7B local a través de gráficos fieles SOLO para un adjunto actual de señal ECG digital 12 derivaciones a 500 Hz, mV/uV. Entrega un PDF profesional del trazado original y observaciones cualitativas de investigación. No inventa mediciones ni localización. Para una foto de EKG usa local_ecg_image_expert; no extraigas muestras inventadas.',
    parameters:schema({ locale:localeField }),timeoutMs:1_500_000,async execute(raw,exec){
      onlyLocal(exec);const a=args(raw),refs=current(exec),file=refs.files[0]
      if(refs.images.length||refs.files.length!==1||!file||file.mediaType!=='application/json') throw Error('Se requiere señal ECG digital JSON autorizada de 12 derivaciones, no una foto ni texto inventado.')
      const original=await readExactFile(runtime.attachments,file,12*1024**2,exec.signal)
      const sourceAttachmentSha256=createHash('sha256').update(original).digest('hex')
      const digital:unknown=JSON.parse(decodeUtf8(original))
      const value=await bridge(ctx).executeLocalExpert({ request:{ expertId:'ecg-image',modality:'ecg-signal',intent:'analyze',
        locale:locale(a),attachments:[{ ref:file.attachmentId,kind:'ecg-signal' }] },payload:{ kind:'ecg',digital } },exec.signal)
      if(value.kind!=='ecg'||!object(value.result)) throw Error('Respuesta de experto inválida.')
      exec.signal.throwIfAborted()
      const attachment=await runtime.attachments.saveFile({ data:value.report,mediaType:'application/pdf',name:'informe-ecg.pdf' })
      return { text:'Informe de investigación PULSE-7B local; resume en español las observaciones cualitativas (no verificadas), sin añadir mediciones ni certeza clínica: '+JSON.stringify({ ...value.result,sourceAttachmentSha256 }),attachment }
    } })
  register({ name:'local_ecg_image_expert',description:'Interpreta con el especialista visual PULSE-7B una imagen actual de ECG autorizada. Devuelve informe PDF con imagen original, calidad y evidencia; no inventa muestras, intervalos ni lesión anatómica exacta. Si no es ECG o el usuario no solicita interpretación, no llames.',
    parameters:schema({ locale:localeField }),timeoutMs:600_000,async execute(raw,exec){
      onlyLocal(exec);const a=args(raw),refs=current(exec),image=refs.images[0]
      if(refs.images.length!==1||refs.files.length||!image||!['image/png','image/jpeg','image/webp'].includes(image.mediaType)||image.bytes>20*1024**2) throw Error('Se requiere una sola imagen actual de ECG autorizada.')
      const stored=await runtime.attachments.readImage(image,exec.signal)
      if(stored.ref.attachmentId!==image.attachmentId||stored.ref.mediaType!==image.mediaType||stored.data.byteLength!==image.bytes) throw Error('Adjunto no coincide.')
      const value=await bridge(ctx).executeLocalExpert({ request:{ expertId:'ecg-image',modality:'image',intent:'analyze',
        locale:locale(a),attachments:[{ ref:image.attachmentId,kind:'image' }] },payload:{ kind:'ecg-image',image:{ mime:image.mediaType,bytes:Buffer.from(stored.data) } } },exec.signal)
      if(value.kind!=='ecg-image') throw Error('Respuesta de experto inválida.')
      exec.signal.throwIfAborted()
      const attachment=await runtime.attachments.saveFile({ data:value.report,mediaType:'application/pdf',name:'informe-ecg-imagen.pdf' })
      return { text:'Informe visual de ECG local, solo investigación y revisión profesional. Resume las observaciones del especialista en español sin añadir datos ni presentar certeza diagnóstica. Si unverifiedModelObservations es null, abstente: '+JSON.stringify(value.result),attachment }
    } })
  register({ name:'local_anatomy_segmentation',description:'Segmenta un volumen actual TC o RM NIfTI (.nii o .nii.gz) o ZIP de una sola serie DICOM convencional sin compresion de pixeles con TotalSegmentator local a resolución completa 1.5mm. No acepta radiografias aisladas, series mezcladas o DICOM multiframe; el Host convierte y verifica la geometria localmente.',
    parameters:schema({ modality:{ type:'string',enum:['ct-volume','mr-volume'] },locale:localeField },['modality']),timeoutMs:2_000_000,
    async execute(raw,exec){
      onlyLocal(exec);const a=args(raw),refs=current(exec),file=refs.files[0]
      const modality=a['modality']
      if((modality!=='ct-volume'&&modality!=='mr-volume')||refs.images.length||refs.files.length!==1||!file||!/\.(?:nii(?:\.gz)?|zip)$/iu.test(file.name??'')) {
        throw Error('Se requiere un volumen NIfTI o ZIP autorizado de una sola serie DICOM, no una imagen aislada.')
      }
      const volume=await readExactFile(runtime.attachments,file,512*1024**2,exec.signal)
      const value=await bridge(ctx).executeLocalExpert({ request:{ expertId:'anatomy-segment',modality,intent:'segment',
        locale:locale(a),attachments:[{ ref:file.attachmentId,kind:modality }] },payload:{ kind:'segment',volume } },exec.signal)
      if(value.kind!=='segment') throw Error('Respuesta de experto inválida.')
      exec.signal.throwIfAborted()
      const attachment=await runtime.attachments.saveFile({ data:value.mask,mediaType:'application/gzip',name:'segmentacion.nii.gz' })
      return { text:'Máscara volumétrica local para revisión profesional. Recibo: '+JSON.stringify(value.receipt),attachment }
    } })
  register({ name:'local_music_generation',description:'Compone música o pista instrumental ORIGINAL local con ACE-Step 1.5 (incluye intro, ambiente y canción original). No uses MiniMax/H3 para sustituir música. No reconstruyas obras, melodías o grabaciones existentes ni adjuntes fuentes protegidas. Conserva siempre los segundos solicitados. El Host ajusta el reloj de códigos antes de sintetizar; si falla la calificación o el WAV, informa el motivo medido, no lo atribuyas a la letra ni hagas una pista más corta.',
    parameters:schema({ description:textField,seconds:{ type:'integer',minimum:5,maximum:180 },originalLyrics:textField,
      vocalLanguage:{ type:'string',description:'Código de idioma de letras originales, si aplica.' },locale:localeField },['description','seconds']),
    timeoutMs:3_600_000,async execute(raw,exec){
      onlyLocal(exec);const a=args(raw),refs=current(exec)
      if(refs.images.length||refs.files.length) throw Error('Generación original de música no usa archivos de referencia.')
      if(typeof a['description']!=='string'||!Number.isSafeInteger(a['seconds'])) throw Error('Solicitud musical inválida.')
      const value=await bridge(ctx).executeLocalExpert({ request:{ expertId:'music-original',modality:'text',intent:'generate-original',
        locale:locale(a),attachments:[] },payload:{ kind:'music',description:a['description'],seconds:a['seconds'],seed:randomInt(0,0x7fffffff),
        ...(typeof a['originalLyrics']==='string'?{ originalLyrics:a['originalLyrics'] }:{}),
        ...(typeof a['vocalLanguage']==='string'?{ vocalLanguage:a['vocalLanguage'] }:{}) } },exec.signal)
      if(value.kind!=='music') throw Error('Respuesta de experto inválida.')
      exec.signal.throwIfAborted()
      const attachment=await runtime.attachments.saveFile({ data:value.audio,mediaType:'audio/wav',name:'musica-original.wav' })
      return { text:'Música original generada localmente. Recibo: '+JSON.stringify(value.receipt),attachment }
    } })
}
