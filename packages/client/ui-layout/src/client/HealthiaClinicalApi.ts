/**
 * Host-native encrypted clinic client. Calls only the existing loopback
 * /health/api endpoints. All credentials and CSRF tokens stay in React memory;
 * no clinical information is exposed to model, chat, storage or global events.
 */
export type ClinicalActor = {
  readonly username: string
  readonly role: 'admin'|'clinician'|'psychologist'|'nurse'|'reception'|'lab'|'radiology'|'pharmacy'|'billing'
  readonly org: string
}
/** Authenticated clinical actor and the CSRF token for protected requests. */
export type ClinicalSession = { readonly actor: ClinicalActor; readonly csrf: string }
/** Versioned patient identity and clinical demographic fields returned by the authorized Host. */
export type ClinicalPatient = {
  readonly id: string; readonly version: number; readonly name: string
  readonly dateOfBirth: string; readonly phone?: string; readonly email?: string
  readonly documentType?: 'cedula'|'passport'|'other'; readonly documentNumber?: string
  readonly sexAtBirth?:'female'|'male'|'intersex'|'unknown'|null
  readonly genderIdentity?:string
  readonly customFields?: Readonly<Record<string,string>>
  readonly medicalHistory?: Readonly<Record<string,string>>
  readonly medicalHistoryReview?: {readonly reviewedAt?:string;readonly reviewedBy?:string}
  readonly allergyReview?: {readonly status:'none-known'|'documented';readonly details:string;
    readonly reviewedAt?:string;readonly reviewedBy?:string}|null
  readonly emailConsent?: boolean; readonly emailVerified?:boolean
  readonly notes?:string
}

/** Entries are server-filtered by the institution, assigned clinician and patient. */
export type ClinicalChartItem = {
  readonly id:string;readonly patientId?:string;readonly createdAt?:string;
  readonly status?:string;readonly [key:string]:unknown
}
/** Longitudinal projection of one authorized patient and their related clinical records. */
export type ClinicalPatientContext = {
  readonly patient:ClinicalPatient
  readonly encounters:readonly ClinicalChartItem[]
  readonly orders:readonly ClinicalChartItem[]
  readonly prescriptions:readonly ClinicalChartItem[]
  readonly observations:readonly ClinicalChartItem[]
  readonly followups:readonly ClinicalChartItem[]
  readonly appointments:readonly ClinicalChartItem[]
  readonly attachments:readonly ClinicalChartItem[]
  readonly timeline:readonly ClinicalChartItem[]
  readonly pending:{readonly orders:number;readonly followups:number;readonly attachments:number}
}
/** Versioned declarative patient intake form configuration. */
export type ClinicalIntakeTemplate = {
  readonly version:1;readonly revision:number
  readonly fields:readonly {readonly id:string;readonly label:string;
    readonly kind:'text'|'number'|'date'|'email'|'tel'|'select';readonly required:boolean;
    readonly choices?:readonly string[]}[]
}
/** Visible potential duplicate identities and count of access-restricted matches. */
export type ClinicalIdentityMatches = {
  readonly matches:readonly {readonly id:string;readonly name:string;
    readonly dateOfBirth:string;readonly reason:string}[]
  readonly restrictedCount:number
}

/** Versioned clinical visit with practitioner, documented findings and workflow state. */
export type ClinicalEncounter = {
  readonly id: string; readonly version: number; readonly patientId: string
  readonly practitioner: string; readonly specialty: string; readonly complaint: string
  readonly history: string; readonly exam: string; readonly assessment: string
  readonly plan: string; readonly status: 'draft'|'reviewed'|'signed'
  readonly signedBy?: string|null; readonly signedAt?: string|null
  readonly interviewAnswers?:Readonly<Record<string,string>>
}
/** Availability and initialization state of the protected clinical service. */
export type ClinicalStatus = {readonly initialized:boolean;readonly enabled:boolean}
/** Institution logo data URL or null when no logo is configured. */
export type ClinicalBranding = {readonly logoDataUrl:string|null}
type Requester = typeof fetch
type ApiMethod = 'GET'|'POST'|'PATCH'
const roles: ReadonlySet<string> = new Set([
  'admin','clinician','psychologist','nurse','reception','lab','radiology','pharmacy','billing',
])
const UUID = /^[0-9a-f-]{36}$/u

/** Error carrying the HTTP status of a failed protected clinical request. */
export class ProtectedClinicError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Respuesta clínica inválida')
  return value as Record<string, unknown>
}
function actorOf(value: unknown): ClinicalActor {
  const actor=object(value)
  if(typeof actor.username!=='string' || typeof actor.org!=='string' || !roles.has(String(actor.role)))
    throw Error('Identidad clínica no verificable')
  return {username:actor.username as string,role:actor.role as ClinicalActor['role'],org:actor.org as string}
}
function sessionOf(value: unknown): ClinicalSession {
  const data=object(value)
  if(typeof data.csrf!=='string'||!/^[a-f0-9]{48}$/u.test(data.csrf))
    throw Error('Protección CSRF clínica no verificable')
  return { actor:actorOf(data.actor), csrf:data.csrf }
}
function listOf<T>(value: unknown, check:(item:unknown)=>item is T):readonly T[] {
  const root=object(value)
  if(!Array.isArray(root.items)||root.items.length>500||!root.items.every(check))
    throw Error('Listado clínico inválido')
  return root.items
}
function patientOf(item: unknown): item is ClinicalPatient {
  if(!item || typeof item!=='object'||Array.isArray(item))return false
  const x=item as Record<string,unknown>
  return typeof x.id==='string'&&typeof x.version==='number'
    &&typeof x.name==='string'&&typeof x.dateOfBirth==='string'
}
function encounterOf(item: unknown): item is ClinicalEncounter {
  if(!item || typeof item!=='object'||Array.isArray(item))return false
  const x=item as Record<string,unknown>
  return typeof x.id==='string'&&typeof x.version==='number'
    &&typeof x.patientId==='string'&&typeof x.complaint==='string'
    &&typeof x.practitioner==='string'&&typeof x.specialty==='string'
    && typeof x.history==='string'&&typeof x.exam==='string'
    &&typeof x.assessment==='string'&&typeof x.plan==='string'
    &&['draft','reviewed','signed'].includes(String(x.status))
}


/** Typed projections of real, encrypted /health resources. These are not browser drafts. */
export type ClinicResourceKind = 'appointments'|'orders'|'prescriptions'|'invoices'|'followups'|'observations'
/** Versioned clinical resource with a stable identifier and resource-specific fields. */
export type ClinicResource = { readonly id:string;readonly version:number;readonly patientId?:string;readonly status?:string;
  readonly createdAt?:string;readonly [key:string]:unknown }
/** Administrative staff identity, role and institution. */
export type ClinicStaff = {readonly username:string;readonly role:string;readonly org:string}
/** Auditable patient-to-staff care assignment and purpose. */
export type ClinicAssignment = {readonly patientId:string;readonly staffId:string;readonly purpose:string;
  readonly grantedBy:string;readonly grantedAt:string}
/** Stable question key and patient-facing interview prompt. */
export type ClinicalInterviewQuestion = {readonly key:string;readonly question:string}
/** Patient-authored preconsultation and its professional review state. */
export type PatientIntakeSubmission={
  readonly id:string;readonly version:number;readonly patientId:string;
  readonly createdAt:string;readonly status:'pending-review'|'reviewed';
  readonly submittedAt:string;readonly source:'patient-portal';
  readonly answers:Readonly<Record<string,string>>;
  readonly reviewedBy?:string;readonly reviewedAt?:string;
}
function patientIntakeOf(value:unknown):value is PatientIntakeSubmission {
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const row=value as Record<string,unknown>,answers=row.answers
  return typeof row.id==='string'&&UUID.test(row.id)&&typeof row.patientId==='string'&&UUID.test(row.patientId)
    &&Number.isSafeInteger(row.version)&&['pending-review','reviewed'].includes(String(row.status))
    &&typeof row.createdAt==='string'&&answers!==null&&typeof answers==='object'&&!Array.isArray(answers)
    &&Object.values(answers as Record<string,unknown>).every(v=>typeof v==='string')
}
/** Bounded interview guidance that explicitly requires clinician assessment. */
export type ClinicalInterviewGuide = {readonly pathway:string;readonly nextQuestions:readonly ClinicalInterviewQuestion[];
  readonly guidance:string;readonly requiresClinicianAssessment:true}
function clinicResourceOf(value:unknown):value is ClinicResource {
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const item=value as Record<string,unknown>
  return typeof item.id==='string'&&UUID.test(item.id)&&Number.isSafeInteger(item.version)&&(item.version as number)>0
}
function clinicStaffOf(value:unknown):value is ClinicStaff {
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const item=value as Record<string,unknown>
  return typeof item.username==='string'&&typeof item.role==='string'&&typeof item.org==='string'
}

/** Discovered editor model route with local or external processing location. */
export type ClinicalEditorModel={id:string;label:string;location:'local'|'external'}
/** Unreviewed model-produced text with numeric warnings and model provenance. */
export type ClinicalEditorProposal={text:string;numericWarnings:readonly string[];provider:string;model:string}
/** Same-origin clinical API client; authentication, access decisions and durable records remain Host-owned. */
export class HealthiaClinicalApi {
  constructor(private readonly requester?: Requester) {}

  private async request(path:string,method:ApiMethod='GET',session?:ClinicalSession,
    body?:Record<string, unknown>):Promise<unknown> {
    if(!/^[a-z][a-z-]*(?:\/[0-9a-f-]{36})?$/u.test(path)
      ||path.includes('..')||!['GET','POST','PATCH'].includes(method))
      throw Error('Ruta clínica no autorizada')
    const headers:Record<string,string>={
      'accept':'application/json','content-type':'application/json','x-phoenix-health':'1',
      ...(session&&method!=='GET'?{'x-phoenix-csrf':session.csrf}:{})
    }
    let response:Response
    try {
      response=await (this.requester ?? fetch)('/health/api/'+path, {
        method,headers,credentials:'same-origin',cache:'no-store',
        ...(body===undefined?{}:{body:JSON.stringify(body)}),
        signal:AbortSignal.timeout((path.startsWith('clinical-field-ai/')||path.startsWith('clinical-context-ai/'))?65000:path==='setup'||path==='login'||path==='icd11-verify'?30000:10000),
      })
    } catch (cause) {
      const timedOut=cause instanceof Error && /timeout|aborted/i.test(cause.name+' '+cause.message)
      throw new ProtectedClinicError(timedOut
        ? 'La conexión clínica agotó el tiempo de respuesta. Comprueba el Host y reintenta.'
        : 'No se pudo conectar con el servicio clínico local. Comprueba que PHOENIX esté activo y reintenta.',503)
    }
    // Error bodies may contain data; never copy response details into logs.
    if(!response.ok) {
      const msg=response.status===401?'Inicia sesión profesional para continuar.'
        :response.status===403?'No tienes permiso para este registro clínico.'
        :response.status===409?'El registro cambió; actualiza antes de guardar.'
        :response.status===404?'Recurso clínico no encontrado.'
        :response.status===429?'Demasiados intentos; inténtalo más tarde.'
        :'El servicio clínico rechazó la operación. Revisa los datos y permisos.'
      throw new ProtectedClinicError(msg,response.status)
    }
    if(!response.headers.get('content-type')?.includes('application/json'))
      throw Error('Respuesta del servicio no es JSON')
    return response.json() as Promise<unknown>
  }
  /**
   * Read the available protected clinical editor model routes.
   * @param session - Authenticated clinical session and CSRF token.
   * @returns Validated local and external route descriptors.
   */
  async editorModels(session:ClinicalSession):Promise<readonly ClinicalEditorModel[]>{
    const data=object(await this.request('clinical-note-ai-status','GET',session))
    if(!Array.isArray(data.models)||!data.models.every(x=>x&&typeof x.id==='string'&&typeof x.label==='string'&&['local','external'].includes(x.location)))
      throw Error('Catálogo de modelos no verificable')
    return data.models as ClinicalEditorModel[]
  }
  /**
   * Request an explicitly confirmed refinement or advisory context review of an editable encounter.
   * @param session - Authenticated clinical session and CSRF token.
   * @param encounter - Current authorized encounter and revision.
   * @param field - Target field or context-review action.
   * @param text - Existing field text supplied for refinement.
   * @param model - Selected clinical editor route.
   * @param confirmed - Explicit user acknowledgement of processing.
   * @returns Unreviewed text proposal and provider provenance.
   */
  async refineEditorField(session:ClinicalSession,encounter:ClinicalEncounter,field:string,text:string,
    model:ClinicalEditorModel,confirmed:boolean):Promise<ClinicalEditorProposal>{
    if(!confirmed||encounter.status!=='draft'||!UUID.test(encounter.id))throw Error('Confirme el procesamiento del borrador')
    const data=object(await this.request((field==='context-review'?'clinical-context-ai/':'clinical-field-ai/')+encounter.id,'POST',session,{
      version:encounter.version,field,text,routeId:model.id,
      confirmLocalProcessing:model.location==='local',confirmExternalProcessing:model.location==='external',
    }))
    const p=object(data.proposal)
    if(p.encounterId!==encounter.id||p.encounterVersion!==encounter.version||p.field!==field
      ||typeof p.text!=='string'||!p.text.trim()||p.text.length>3900||p.requiresClinicianReview!==true
      ||typeof p.provider!=='string'||typeof p.model!=='string'||p.location!==model.location
      ||!Array.isArray(p.numericWarnings)||!p.numericWarnings.every(x=>typeof x==='string'))
      throw Error('Propuesta clínica no verificable')
    return {text:p.text,numericWarnings:p.numericWarnings as string[],provider:p.provider,model:p.model}
  }
  /**
   * Read clinical service availability and setup state.
   * @returns Validated enabled and initialized flags.
   */
  async status():Promise<ClinicalStatus> {
    const v=object(await this.request('status'))
    if(typeof v.enabled!=='boolean'||typeof v.initialized!=='boolean')throw Error('Estado clínico inválido')
    return {initialized:v.initialized,enabled:v.enabled}
  }
  /**
   * Restore the authenticated protected clinical session.
   * @returns Validated actor and CSRF token.
   */
  async session():Promise<ClinicalSession> {
    return sessionOf(await this.request('session'))
  }
  /**
   * Retrieve the institution's validated logo.
   * @returns Logo data URL or null.
   */
  async branding():Promise<string|null> {
    const value=object(await this.request('branding'))
    if(value.logoDataUrl!==null && (typeof value.logoDataUrl!=='string'
      || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u.test(value.logoDataUrl)))
      throw Error('Logo clínico inválido')
    return value.logoDataUrl
  }
  /**
   * Initialize a new local clinic through the protected Host.
   * @param organization - Institution name.
   * @param username - Initial administrator username.
   * @param password - Administrator password.
   * @param logoDataUrl - Optional institution logo.
   */
  async setup(organization:string,username:string,password:string,logoDataUrl?:string|null):Promise<void> {
    if(password.length<6||password.length>256)throw Error('La contraseña requiere al menos 6 caracteres')
    await this.request('setup','POST',undefined,{organization,username,password,
      ...(logoDataUrl?{logoDataUrl}:{})})
  }
  /**
   * Update the institution logo through an authenticated request.
   * @param session - Authenticated clinical session and CSRF token.
   * @param logoDataUrl - New logo or null to clear it.
   * @returns Confirmed stored logo or null.
   */
  async updateBranding(session:ClinicalSession,logoDataUrl:string|null):Promise<string|null> {
    const value=object(await this.request('branding','POST',session,{logoDataUrl}))
    if(value.logoDataUrl!==null && typeof value.logoDataUrl!=='string')throw Error('Logo clínico inválido')
    return value.logoDataUrl
  }
  /**
   * Authenticate a clinical staff account.
   * @param username - Staff username.
   * @param password - Staff password.
   * @returns Validated authenticated session.
   */
  async login(username:string,password:string):Promise<ClinicalSession> {
    return sessionOf(await this.request('login','POST',undefined,{username,password}))
  }
  /**
   * End the protected staff session.
   * @param session - Authenticated clinical session and CSRF token.
   */
  async logout(session:ClinicalSession):Promise<void> {
    await this.request('logout','POST',session)
  }
  /**
   * List patient records visible to the authenticated actor.
   * @param session - Authenticated clinical session and CSRF token.
   * @returns Validated patient records.
   */
  async patients(session:ClinicalSession):Promise<readonly ClinicalPatient[]> {
    return listOf(await this.request('patients','GET',session),patientOf)
  }
  /**
   * Register a patient through the clinical Host.
   * @param session - Authenticated clinical session and CSRF token.
   * @param input - New patient demographics and optional custom fields.
   * @returns Validated created patient record.
   */
  async createPatient(session:ClinicalSession,input:{
    name:string;dateOfBirth:string;phone?:string;email?:string;
    sexAtBirth?:'female'|'male'|'intersex'|'unknown';
    documentType?:string;documentNumber?:string;customFields?:Readonly<Record<string,string>>;
    notes?:string;confirmDistinct?:boolean;distinctReason?:string;
  }):Promise<ClinicalPatient> {
    const v=object(await this.request('patients','POST',session,{...input}))
    if(!patientOf(v.record))throw Error('Confirmación de paciente inválida')
    return v.record
  }

  /**
   * Read the authorized longitudinal projection. The Host never returns other patients.
   * @param session - Authenticated clinical session and CSRF token.
   * @param patientId - Patient UUID.
   * @returns Validated longitudinal projection of the selected patient.
   */
  async patientContext(session:ClinicalSession,patientId:string):Promise<ClinicalPatientContext> {
    if(!UUID.test(patientId))throw Error('Identificador de paciente inválido')
    const root=object(await this.request('patient-context/'+patientId,'GET',session))
    const context=object(root.context)
    if(!patientOf(context.patient)||(context.patient as ClinicalPatient).id!==patientId)
      throw Error('El expediente recibido no corresponde al paciente solicitado')
    const names=['encounters','orders','prescriptions','observations','followups',
      'appointments','attachments','timeline'] as const
    const lists:Record<string,readonly ClinicalChartItem[]>={}
    for(const name of names) {
      const items=context[name]
      if(!Array.isArray(items)||items.length>500||!items.every(item=>{
        if(!item||typeof item!=='object'||Array.isArray(item))return false
        const row=item as Record<string,unknown>
        return typeof row.id==='string'&&row.patientId===patientId
      }))throw Error('El servicio devolvió referencias clínicas incompatibles con el paciente')
      lists[name]=items as ClinicalChartItem[]
    }
    const pending=object(context.pending)
    if(!['orders','followups','attachments'].every(key=>
      Number.isSafeInteger(pending[key])&&(pending[key] as number)>=0))
      throw Error('Estado del expediente inválido')
    return {patient:context.patient as ClinicalPatient,
      encounters:lists.encounters!,orders:lists.orders!,
      prescriptions:lists.prescriptions!,observations:lists.observations!,
      followups:lists.followups!,appointments:lists.appointments!,
      attachments:lists.attachments!,timeline:lists.timeline!,
      pending:{orders:pending.orders as number,followups:pending.followups as number,attachments:pending.attachments as number}}
  }
  /**
   * Medical history is submitted directly to the encrypted EHR, never to chat.
   * @param session - Authenticated clinical session and CSRF token.
   * @param patient - Current authorized patient record and version.
   * @param history - Documented clinical history fields.
   * @returns Updated patient record.
   */
  async updatePatientHistory(session:ClinicalSession,patient:ClinicalPatient,
    history:Readonly<Record<string,string>>):Promise<ClinicalPatient> {
    if(!UUID.test(patient.id)||!Number.isSafeInteger(patient.version)||patient.version<1)
      throw Error('Identidad o versión de paciente inválida')
    const record=object(await this.request('patients/'+patient.id,'PATCH',session,{
      action:'history',version:patient.version,record:{...history}
    }))
    if(!patientOf(record.record)||(record.record as ClinicalPatient).id!==patient.id)
      throw Error('La confirmación no corresponde al expediente solicitado')
    return record.record as ClinicalPatient
  }
  /**
   * Update identity context with the observed patient revision.
   * @param session - Authenticated clinical session and CSRF token.
   * @param patient - Current authorized patient record and version.
   * @param input - Recorded sex and gender identity context.
   * @returns Updated patient record.
   */
  async updatePatientIdentityContext(session:ClinicalSession,patient:ClinicalPatient,input:{
    sexAtBirth?:'female'|'male'|'intersex'|'unknown';genderIdentity:string
  }):Promise<ClinicalPatient> {
    if(!UUID.test(patient.id)||!Number.isSafeInteger(patient.version)||patient.version<1)
      throw Error('Paciente o versión inválida')
    if(input.genderIdentity.length>160)throw Error('Identidad referida demasiado extensa')
    const response=object(await this.request('patients/'+patient.id,'PATCH',session,{
      version:patient.version,action:'identity-context',...input,
    }))
    if(!patientOf(response.record)||(response.record as ClinicalPatient).id!==patient.id)
      throw Error('No coincide la confirmación del expediente')
    return response.record as ClinicalPatient
  }
  /**
   * A verified negative allergy review is never inferred from empty fields.
   * @param session - Authenticated clinical session and CSRF token.
   * @param patient - Current authorized patient record and version.
   * @param status - Explicit clinician-reviewed allergy status.
   * @param details - Documented allergy details.
   * @returns Updated patient record.
   */
  async reviewPatientAllergies(session:ClinicalSession,patient:ClinicalPatient,
    status:'none-known'|'documented',details:string):Promise<ClinicalPatient> {
    if(!UUID.test(patient.id)||!Number.isSafeInteger(patient.version)||patient.version<1
      ||!['none-known','documented'].includes(status)||details.length>2500
      ||status==='documented'&&!details.trim())
      throw Error('Revisión de alergias inválida')
    const response=object(await this.request('patients/'+patient.id,'PATCH',session,{
      version:patient.version,action:'allergy-review',status,details:status==='documented'?details.trim():''
    }))
    if(!patientOf(response.record)||(response.record as ClinicalPatient).id!==patient.id)
      throw Error('La confirmación no corresponde al paciente')
    return response.record as ClinicalPatient
  }
  /**
   * Retrieve the institution's configured patient intake schema.
   * @param session - Authenticated clinical session and CSRF token.
   * @returns Validated template and revision.
   */
  async patientIntakeTemplate(session:ClinicalSession):Promise<ClinicalIntakeTemplate> {
    const root=object(await this.request('patient-intake-template','GET',session))
    const template=object(root.template)
    if(template.version!==1||!Number.isSafeInteger(template.revision)
      ||!Array.isArray(template.fields)||template.fields.length>64
      ||!template.fields.every(entry=>entry&&typeof entry==='object'&&!Array.isArray(entry)
        &&typeof entry.id==='string'&&typeof entry.label==='string'
        &&typeof entry.kind==='string'&&typeof entry.required==='boolean'))
      throw Error('Formulario de admisión no verificable')
    return template as unknown as ClinicalIntakeTemplate
  }
  /**
   * Check potential duplicate identities before registration.
   * @param session - Authenticated clinical session and CSRF token.
   * @param input - Candidate identity and contact fields.
   * @returns Visible matches and restricted match count.
   */
  async patientIdentityMatches(session:ClinicalSession,input:{
    name:string;dateOfBirth:string;documentType?:string;documentNumber?:string;
    phone?:string;email?:string
  }):Promise<ClinicalIdentityMatches> {
    const root=object(await this.request('patient-identity-match','POST',session,{...input}))
    const result=object(root.result)
    if(!Array.isArray(result.matches)||result.matches.length>8
      ||!Number.isSafeInteger(result.restrictedCount))
      throw Error('Resultado de identidades inválido')
    if(!result.matches.every(item=>item&&typeof item==='object'&&!Array.isArray(item)
      &&typeof item.id==='string'&&typeof item.name==='string'
      &&typeof item.dateOfBirth==='string'&&typeof item.reason==='string'))
      throw Error('Coincidencias de identidad inválidas')
    return result as unknown as ClinicalIdentityMatches
  }

  /**
   * List encounters authorized for the current clinical actor.
   * @param session - Authenticated clinical session and CSRF token.
   * @returns Validated encounter records.
   */
  async encounters(session:ClinicalSession):Promise<readonly ClinicalEncounter[]> {
    return listOf(await this.request('encounters','GET',session),encounterOf)
  }
  /**
   * Create a manual clinical encounter for an authorized patient.
   * @param session - Authenticated clinical session and CSRF token.
   * @param values - Patient, specialty and documented complaint.
   * @returns Created encounter.
   */
  async createEncounter(session:ClinicalSession,values:{
    patientId:string;specialty:string;complaint:string;
  }):Promise<ClinicalEncounter> {
    const v=object(await this.request('encounters','POST',session,{...values,mode:'manual'}))
    if(!encounterOf(v.record))throw Error('Confirmación de consulta inválida')
    return v.record
  }
  /**
   * Save editable clinical note fields using the current revision.
   * @param session - Authenticated clinical session and CSRF token.
   * @param encounter - Current authorized encounter and revision.
   * @param values - History, exam, assessment and plan.
   * @returns Updated encounter.
   */
  async saveEncounter(session:ClinicalSession,encounter:ClinicalEncounter,values:{
    history:string;exam:string;assessment:string;plan:string;
  }):Promise<ClinicalEncounter> {
    if(!UUID.test(encounter.id)||!Number.isSafeInteger(encounter.version)
      ||encounter.status==='signed')throw Error('Consulta firmada o versión inválida')
    if(!values.history.trim()||values.history.length>16000||
      values.exam.length>8000||values.assessment.length>8000||values.plan.length>8000)
      throw Error('La nota supera el límite de cada sección o no contiene historia clínica.')
    const v=object(await this.request('encounters/'+encounter.id,'PATCH',session,{
      version:encounter.version,action:'document',...values
    }))
    if(!encounterOf(v.record)||v.record.id!==encounter.id||v.record.patientId!==encounter.patientId)
      throw Error('Confirmación de consulta no coincide con el paciente')
    if (v.record.version !== encounter.version + 1)
      throw Error('Versión de consulta no confirmada; recarga antes de guardar.')
    return v.record
  }
  /**
   * Role-filtered resources from the encrypted Host; authorization remains server-owned.
   * @param session - Authenticated clinical session and CSRF token.
   * @param kind - Allowlisted clinical resource collection.
   * @returns Role-filtered clinical resource records.
   */
  async listClinicResources(session:ClinicalSession,kind:ClinicResourceKind):Promise<readonly ClinicResource[]> {
    return listOf(await this.request(kind,'GET',session),clinicResourceOf)
  }
  /**
   * Create a resource in an allowlisted collection.
   * @param session - Authenticated clinical session and CSRF token.
   * @param kind - Allowlisted clinical resource collection.
   * @param input - Resource-specific values validated by the Host.
   * @returns Confirmed created record.
   */
  async createClinicResource(session:ClinicalSession,kind:ClinicResourceKind,
    input:Readonly<Record<string,unknown>>):Promise<ClinicResource> {
    const data=object(await this.request(kind,'POST',session,{...input}))
    if(!clinicResourceOf(data.record))throw Error('Confirmación del registro clínico inválida')
    if(typeof input.patientId==='string'&&data.record.patientId!==input.patientId)
      throw Error('El registro se vinculó a un paciente diferente')
    return data.record
  }
  /**
   * Apply a versioned update to a clinical resource.
   * @param session - Authenticated clinical session and CSRF token.
   * @param kind - Allowlisted clinical resource collection.
   * @param current - Current resource identifier and version.
   * @param changes - Requested resource field changes.
   * @returns Confirmed updated record.
   */
  async updateClinicResource(session:ClinicalSession,kind:ClinicResourceKind,
    current:ClinicResource,changes:Readonly<Record<string,unknown>>):Promise<ClinicResource> {
    if(!clinicResourceOf(current))throw Error('Identificador o versión inválidos')
    const data=object(await this.request(kind+'/'+current.id,'PATCH',session,{
      ...changes,version:current.version,
    }))
    if(!clinicResourceOf(data.record)||data.record.id!==current.id
      ||(current.patientId!==undefined&&data.record.patientId!==current.patientId))
      throw Error('Versión clínica o paciente incompatible')
    return data.record
  }
  /**
   * Request professional review of a draft encounter.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current authorized encounter and revision.
   * @returns Reviewed encounter.
   */
  async reviewEncounter(session:ClinicalSession,current:ClinicalEncounter):Promise<ClinicalEncounter> {
    if(current.status!=='draft')throw Error('La consulta no está en borrador')
    const data=object(await this.request('encounters/'+current.id,'PATCH',session,{
      version:current.version,action:'review',
    }))
    if(!encounterOf(data.record)||data.record.id!==current.id||data.record.patientId!==current.patientId
      ||data.record.status!=='reviewed')throw Error('Revisión clínica no confirmada')
    return data.record
  }
  /**
   * Sign an already reviewed encounter through the Host.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current authorized encounter and revision.
   * @returns Confirmed signed encounter.
   */
  async signEncounter(session:ClinicalSession,current:ClinicalEncounter):Promise<ClinicalEncounter> {
    if(current.status!=='reviewed')throw Error('Primero revise la versión de la consulta')
    const data=object(await this.request('encounters/'+current.id,'PATCH',session,{
      version:current.version,action:'sign',
    }))
    if(!encounterOf(data.record)||data.record.id!==current.id||data.record.patientId!==current.patientId
      ||data.record.status!=='signed')throw Error('Firma profesional no confirmada')
    return data.record
  }
  /**
   * Read bounded interview guidance for an authorized encounter.
   * @param session - Authenticated clinical session and CSRF token.
   * @param encounterId - Encounter UUID.
   * @returns Validated next questions and assessment guidance.
   */
  async interviewGuide(session:ClinicalSession,encounterId:string):Promise<ClinicalInterviewGuide> {
    if(!UUID.test(encounterId))throw Error('Consulta inválida')
    const response=object(await this.request('interview/'+encounterId,'GET',session))
    const guide=object(response.guide)
    if(!Array.isArray(guide.nextQuestions)||guide.nextQuestions.length>4||
      !guide.nextQuestions.every(q=>q&&typeof q==='object'&&typeof q.key==='string'
        &&/^[a-z_]{1,40}$/u.test(q.key)&&typeof q.question==='string'))
      throw Error('Guía de entrevista no verificable')
    return guide as unknown as ClinicalInterviewGuide
  }
  /**
   * Verify an exact ICD-11 code through the protected Host.
   * @param session - Authenticated clinical session and CSRF token.
   * @param code - Single ICD-11 MMS stem code.
   * @returns Confirmed code, release, source and verification time.
   */
  async verifyIcd11(session:ClinicalSession,code:string):Promise<{code:string;release:string;source:string;verifiedAt:string}>{
    if(!/^[0-9A-Z]{4,7}(?:\.[0-9A-Z]{1,4})?$/u.test(code))throw Error('Introduce un código simple CIE-11')
    const data=object(object(await this.request('icd11-verify','POST',session,{code})).verification)
    if(data.code!==code||typeof data.release!=='string'||typeof data.source!=='string'||typeof data.verifiedAt!=='string'
      ||data.source!=='https://id.who.int/icd/release/11/'+data.release+'/mms/codeinfo/'+encodeURIComponent(code))
      throw Error('No se confirmó la verificación oficial')
    return {code,release:data.release,source:data.source,verifiedAt:data.verifiedAt}
  }
  /**
   * Load a saved interview answer only if its revision matches the encounter.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current authorized encounter and revision.
   * @returns Saved question key and answer text or null.
   */
  async loadInterviewDraft(session:ClinicalSession,current:ClinicalEncounter):Promise<{key:string;text:string}|null> {
    if(!UUID.test(current.id))throw Error('Consulta inválida')
    const response=object(await this.request('clinical-draft/'+current.id,'GET',session))
    if(response.draft===null)return null
    const values=object(object(response.draft).values)
    if(values.encounterVersion!==String(current.version))return null
    if(typeof values.answerKey!=='string'||!/^[a-z_]{1,40}$/u.test(values.answerKey)
      ||typeof values.answerText!=='string'||values.answerText.length>1600)throw Error('Borrador de interrogatorio inválido')
    return {key:values.answerKey,text:values.answerText}
  }
  /**
   * Persist an unfinished interview answer without submitting it.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current authorized encounter and revision.
   * @param key - Stable interview question key.
   * @param text - Draft answer text.
   */
  async saveInterviewDraft(session:ClinicalSession,current:ClinicalEncounter,key:string,text:string):Promise<void> {
    if(!UUID.test(current.id)||!(/^[a-z_]{1,40}$/u.test(key))||text.length>1600)
      throw Error('Borrador de interrogatorio inválido')
    const receipt=object(await this.request('clinical-draft/'+current.id,'PATCH',session,{
      values:{encounterVersion:String(current.version),answerKey:key,answerText:text},expanded:[],
    }))
    if(typeof receipt.savedAt!=='string')throw Error('El borrador no quedó confirmado')
  }
  /**
   * Discard the protected draft answer for an encounter.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current authorized encounter and revision.
   */
  async clearInterviewDraft(session:ClinicalSession,current:ClinicalEncounter):Promise<void>{
    if(!UUID.test(current.id))throw Error('Consulta inválida')
    const receipt=object(await this.request('clinical-draft/'+current.id,'POST',session,{action:'clear'}))
    if(receipt.cleared!==true)throw Error('No se pudo descartar el borrador protegido')
  }
  /**
   * Record a validated interview answer on the observed encounter revision.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current authorized encounter and revision.
   * @param key - Interview question key.
   * @param answer - Documented answer.
   * @returns Updated encounter.
   */
  async answerInterview(session:ClinicalSession,current:ClinicalEncounter,
    key:string,answer:string):Promise<ClinicalEncounter> {
    if(!/^[a-z_]{1,40}$/u.test(key)||!answer.trim()||answer.length>1600)
      throw Error('Respuesta de entrevista inválida')
    const response=object(await this.request('encounters/'+current.id,'PATCH',session,{
      version:current.version,action:'answer',field:key,answer:answer.trim(),
    }))
    if(!encounterOf(response.record)||response.record.id!==current.id||
      response.record.patientId!==current.patientId)
      throw Error('La respuesta no quedó registrada en la consulta')
    return response.record
  }
  /**
   * Read preconsultations for one authorized patient.
   * @param session - Authenticated clinical session and CSRF token.
   * @param patientId - Patient UUID.
   * @returns Validated patient-scoped submissions.
   */
  async patientIntakes(session:ClinicalSession,patientId:string):Promise<readonly PatientIntakeSubmission[]> {
    if(!UUID.test(patientId))throw Error('Paciente inválido')
    const result=listOf(await this.request('patient-intakes/'+patientId,'GET',session),patientIntakeOf)
    if(result.some(item=>item.patientId!==patientId))throw Error('Se recibió una preconsulta de otro paciente')
    return result
  }
  /**
   * Acknowledge a pending patient submission without declaring its statements verified diagnoses.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current pending preconsultation and version.
   * @returns Confirmed reviewed submission.
   */
  async reviewPatientIntake(session:ClinicalSession,current:PatientIntakeSubmission):Promise<PatientIntakeSubmission> {
    if(!patientIntakeOf(current)||current.status!=='pending-review')
      throw Error('Preconsulta inexistente o ya revisada')
    const response=object(await this.request('patient-intake-review/'+current.id,'PATCH',session,{
      action:'review',version:current.version,
    }))
    if(!patientIntakeOf(response.record)||response.record.id!==current.id
      ||response.record.patientId!==current.patientId||response.record.status!=='reviewed')
      throw Error('No se confirmó la revisión de la preconsulta')
    return response.record
  }
  /**
   * Read the authorized administrative staff directory.
   * @param session - Authenticated clinical session and CSRF token.
   * @returns Validated staff entries.
   */
  async clinicStaff(session:ClinicalSession):Promise<readonly ClinicStaff[]> {
    return listOf(await this.request('staff','GET',session),clinicStaffOf)
  }
  /**
   * Create a staff account via the clinical administration endpoint.
   * @param session - Authenticated clinical session and CSRF token.
   * @param values - New username, password and role.
   */
  async createClinicStaff(session:ClinicalSession,values:{
    username:string;password:string;role:string
  }):Promise<void> {
    await this.request('staff','POST',session,values)
  }
  /**
   * Read the bounded administrative patient selector.
   * @param session - Authenticated clinical session and CSRF token.
   * @returns Patient identifiers and names only.
   */
  async clinicPatientOptions(session:ClinicalSession):Promise<readonly {id:string;name:string}[]> {
    const response=object(await this.request('patient-options','GET',session))
    const items=response.items
    if(!Array.isArray(items)||items.length>500||!items.every(v=>v&&typeof v==='object'
      &&typeof v.id==='string'&&UUID.test(v.id)&&typeof v.name==='string'))
      throw Error('Directorio administrativo inválido')
    return items as {id:string;name:string}[]
  }
  /**
   * Read clinical care assignments from the protected Host.
   * @param session - Authenticated clinical session and CSRF token.
   * @returns Validated assignment entries.
   */
  async clinicAssignments(session:ClinicalSession):Promise<readonly ClinicAssignment[]> {
    const response=object(await this.request('assignments','GET',session))
    const rows=response.items
    if(!Array.isArray(rows)||rows.length>500||!rows.every(v=>v&&typeof v==='object'
      &&typeof v.patientId==='string'&&UUID.test(v.patientId)
      &&typeof v.staffId==='string'&&typeof v.purpose==='string'))
      throw Error('Asignaciones clínicas inválidas')
    return rows as ClinicAssignment[]
  }
  /**
   * Grant or revoke a care assignment.
   * @param session - Authenticated clinical session and CSRF token.
   * @param values - Patient, staff, action and optional purpose.
   */
  async setClinicAssignment(session:ClinicalSession,values:{
    patientId:string;staffId:string;action:'grant'|'revoke';purpose?:string
  }):Promise<void> {
    if(!UUID.test(values.patientId)||!values.staffId.trim())throw Error('Asignación inválida')
    await this.request('assignments','POST',session,values)
  }
  /**
   * Create a clinical note draft from recorded interview answers without overwriting existing history.
   * @param session - Authenticated clinical session and CSRF token.
   * @param current - Current authorized encounter and revision.
   * @returns Encounter with the confirmed draft note.
   */
  async draftEncounterFromInterview(session:ClinicalSession,current:ClinicalEncounter):Promise<ClinicalEncounter> {
    if(current.status==='signed'||current.history.trim())throw Error('La historia existente no debe sobrescribirse')
    const response=object(await this.request('encounters/'+current.id,'PATCH',session,{
      version:current.version,action:'draft-from-interview',
    }))
    if(!encounterOf(response.record)||response.record.id!==current.id||
      response.record.patientId!==current.patientId)
      throw Error('La nota no quedó registrada en el expediente')
    return response.record
  }
}
