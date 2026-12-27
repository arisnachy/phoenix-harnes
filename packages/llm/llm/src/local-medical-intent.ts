import type { ContentBlock } from './types.ts'

/** Only metadata from an actual current user claim; never trust a filename to
 * identify a medical modality or authorize processing. */
export type LocalExpertAttachmentHints={ image:boolean;file:boolean;document:boolean;volume:boolean;signal:boolean }
export function localExpertAttachmentHints(content:readonly ContentBlock[]):LocalExpertAttachmentHints {
  const out={ image:false,file:false,document:false,volume:false,signal:false }
  for(const block of content){
    if(block.type==='image')out.image=true
    if(block.type!=='file')continue
    out.file=true
    const mime=block.attachment.mediaType,name=block.attachment.name??''
    if(mime==='application/pdf'||mime==='text/plain'||mime==='text/csv'||mime==='application/json')out.document=true
    if(/\.(?:nii(?:\.gz)?|zip)$/iu.test(name))out.volume=true
    if(mime==='application/json')out.signal=true
  }
  return out
}
export type LocalMedicalIntent='medical'|'ecg'|'ecg-image'|'segment'|'conditional-medical'|'conditional-volume'|'conditional-signal'
const empty:LocalExpertAttachmentHints={ image:false,file:false,document:false,volume:false,signal:false }
const negation=new RegExp('\\b(?:no|nunca|never|do not|don\'t)\\s+(?:me\\s+)?'
  +'(?:analices|interpretes|segmentes|revises|expliques|generes|crees|hagas|analyze|interpret|segment)\\b','u')
const generation=new RegExp('\\b(?:haz(?:me)?|crea(?:me)?|genera(?:me)?|dibuja(?:me)?|produce|quiero|make|create|draw|generate)'
  +'\\s+(?:(?:un|una|el|la|a|an|the)\\s+)?'
  +'(?:imagen|foto|ilustracion|retrato|video|pelicula|clip|image|photo|movie|song|cancion|musica)\\b','u')
const clinicalTerms=new RegExp('\\b(?:medicina|medico|medica|clinico|clinica|radiografia|rayos x|ecg|ekg|electrocardiograma|'
  +'hemograma|laboratorio|analitica|tomografia|resonancia|diagnostico|sintomas?|tratamiento|medicamento|hipertension|diabetes|'
  +'hemoglobina|glucosa|creatinina|colesterol|plaquetas|fiebre|dolor|dosis|medical|medicine|diagnosis|symptoms?|treatment|'
  +'blood test|x-ray)\\b','u')
const requestTerms=new RegExp('\\b(?:analiza(?:me)?|interpreta(?:me)?|evalua|revisa|examina|describe|explica|consulta|'
  +'analyze|interpret|que|cual|como|cuanto|cuando|por que|tengo|me duele|puedo|debo|what|how|why|which|should)\\b','u')
const genericRequest=new RegExp('^[¿?\\s]*(?:que (?:ves|dice|significa|opinas|es|tiene|observas)|mira|analiza(?:me)?|'
  +'interpreta(?:me)?|revisa|examina|describe|explica|lee|what (?:do you see|is this)|analyze|review)\\b','u')

/** High-confidence schema offers and conditional hints only. This is not a
 * medical classifier, a diagnosis, an authorization, or a GPU invocation. */
export function classifyLocalMedicalIntent(
  text:string|undefined,attachments:LocalExpertAttachmentHints=empty,
):LocalMedicalIntent|undefined {
  const query=(text??'').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu,'').trim()
  if(negation.test(query)||generation.test(query))return undefined
  const medical=clinicalTerms.test(query)
  const question=requestTerms.test(query)
  const volumeDomain=/\b(?:tc|ct|rm|mr|tomografia|resonancia|volumen|nifti|dicom)\b/u.test(query)
  if(/\b(?:segmenta(?:me)?|segmentar|segmentacion|segment)\b/u.test(query)&&(volumeDomain||attachments.volume))return 'segment'
  if(attachments.image&&/\b(?:ecg|ekg|electrocardiograma)\b/u.test(query))return 'ecg-image'
  if(question&&/\b(?:ecg|ekg|electrocardiograma)\b/u.test(query)
    &&(attachments.signal||/\b(?:senal|digital|derivaciones)\b/u.test(query))&&!attachments.image)return 'ecg'
  if(question&&(medical||(attachments.image||attachments.document)&&volumeDomain))return 'medical'
  // Generic "what do you see?" or bare attachment. Qwen decides if the
  // actual content is clinical and the user requests interpretation.
  const generic=query===''||genericRequest.test(query)
  if(generic||((medical||volumeDomain)&&(attachments.file||attachments.image))){
    if(attachments.volume&&!attachments.image)return 'conditional-volume'
    if(attachments.signal&&!attachments.image)return 'conditional-signal'
    if(attachments.image||attachments.document)return 'conditional-medical'
  }
  return undefined
}
