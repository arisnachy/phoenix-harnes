import { inspectAnatomicalGlb, verifyAnatomicalEvidence } from './health-anatomy.ts'
import { evaluateStudyEvidence } from './health-diagnostic-evidence.ts'
/**
 * PHOENIX Health: local encrypted record service (clinical pilot).
 * All clinical payloads encrypted with AES-256-GCM, bound to record identity/version.
 * Authenticated roles and audited transactions; no model-facing service.
 */
import type { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { localInterviewPlan, type ClinicalInterviewGuide } from './health-interview.ts'
import { composeProtectedClinicalNote, type ClinicalNoteProposal } from './health-note-draft.ts'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { DEFAULT_PATIENT_INTAKE, parsePatientIntakeTemplate, patientIntakeValues, patientIdentityMatch, validatePatientDocument } from './health-patient-intake.ts'
import type { CandidateIdentity, PatientIntakeTemplate } from './health-patient-intake.ts'
import { mkdirSync, chmodSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

type Role = 'admin'|'clinician'|'psychologist'|'nurse'|'reception'|'lab'|'radiology'|'pharmacy'|'billing'
type Kind = 'patients'|'encounters'|'appointments'|'orders'|'prescriptions'|'inventory'|'invoices'|'followups'|'observations'
type Actor = { username:string; role:Role; org:string }
/** Authenticated clinical principal with organization and professional role. */
export type ClinicActor = Readonly<Actor>
type RecordData = Record<string,unknown>
type Row = { id:string; org:string; kind:Kind|'attachment'|'draft'|'study-interpretation'|'patient-submission'; version:number; iv:string; tag:string; payload:string; created_at:string; updated_at:string }
type AttachmentRow = Omit<Row,'kind'|'updated_at'> & { patient_id:string; encounter_id:string|null; uploaded_by:string }
type Staff = { username:string; org:string; role:Role; salt:string; digest:string }
type Session = { actor:Actor; expires:number; csrf:string }
type PatientPortalSession = {accountId:string;org:string;patientId:string;csrf:string;expires:number}
const TYPES = new Set<Kind>(['patients','encounters','appointments','orders','prescriptions','inventory','invoices','followups','observations'])
const ROLES = new Set<Role>(['admin','clinician','psychologist','nurse','reception','lab','radiology','pharmacy','billing'])
const READ:Record<Kind,readonly Role[]> = {
  patients:['admin','clinician','psychologist','nurse','reception'],
  encounters:['admin','clinician','psychologist','nurse'],
  appointments:['admin','clinician','psychologist','nurse','reception'],
  orders:['admin','clinician','psychologist','nurse','lab','radiology'],
  prescriptions:['admin','clinician','pharmacy'],
  inventory:['admin','pharmacy'],
  invoices:['admin','billing'],
  followups:['admin','clinician','psychologist','nurse','reception'],
  observations:['clinician'],
}
const WRITE:Record<Kind,readonly Role[]> = {
  patients:['admin','clinician','reception'],
  encounters:['clinician','psychologist'],
  appointments:['admin','reception','clinician','psychologist'],
  orders:['clinician','psychologist'],
  prescriptions:['clinician'],
  inventory:['admin','pharmacy'],
  invoices:['admin','billing'],
  followups:['admin','clinician','psychologist','nurse','reception'],
  observations:['clinician'],
}
const MAX=200_000
function fail(message:string):never { throw new Error(message) }
function str(x:unknown,label:string,max=512):string {
  if(typeof x!=='string'||x.trim().length<1||x.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(x))fail(label+' inválido')
  return x.trim()
}
function text(x:unknown,label:string,max=4000):string {return str(x,label,max)}
/** Optional encounter columns are never silently sliced: reject oversized data. */
function biologicalSex(value:unknown):string|undefined {
  if(value===undefined||value===null||value==='')return undefined
  if(!['female','male','intersex','unknown'].includes(String(value)))fail('Sexo registrado al nacer inválido')
  return String(value)
}
function optionalNoteText(value:unknown,label:string,max:number):string {
  if(value===undefined||value===null||value==='')return ''
  if(typeof value!=='string')fail(label+' inválido')
  return value.trim()?str(value,label,max):''
}

function obj(x:unknown):RecordData {
  if(!x||typeof x!=='object'||Array.isArray(x))fail('Datos inválidos')
  return x as RecordData
}
/** Minimum password length enforced by local clinic credential validation. */
export const CLINIC_MIN_PASSWORD_LENGTH=6
function safePassword(p:unknown):string {
  if(typeof p!=='string'||p.length<CLINIC_MIN_PASSWORD_LENGTH||p.length>256)
    fail('La contraseña requiere al menos 6 caracteres')
  return p
}
/** Branding is public, but untrusted image data must never become executable HTML or SVG. */
function safeClinicLogo(value:unknown):string|null {
  if(value===undefined||value===null)return null
  if(typeof value!=='string'||value.length>220_000)fail('Logo institucional inválido o demasiado grande')
  const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(value)
  if(!match)fail('Logo institucional: solo PNG, JPG o WebP')
  const bytes=Buffer.from(match[2]!, 'base64')
  if(bytes.length<16||bytes.length>160_000||bytes.toString('base64')!==match[2])
    fail('Logo institucional inválido o demasiado grande (máximo 160 KB)')
  const valid=match[1]==='png'
    ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : match[1]==='jpeg'
      ? bytes[0]===255&&bytes[1]===216&&bytes[2]===255
      : bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'
  if(!valid)fail('El contenido no corresponde al formato de imagen declarado')
  return value
}
function hash(password:string,salt:string):string {return scryptSync(password,Buffer.from(salt,'hex'),32).toString('hex')}
function eq(a:string,b:string):boolean {
  const x=Buffer.from(a,'hex'),y=Buffer.from(b,'hex');return x.length===y.length&&timingSafeEqual(x,y)
}
function date(x:unknown):string {const s=str(x,'Fecha',48);if(!/^\d{4}-\d\d-\d\dT/u.test(s)||!Number.isFinite(Date.parse(s)))fail('Fecha ISO requerida');return new Date(s).toISOString()}
function withLimit(value:unknown):RecordData {const x=obj(value);if(JSON.stringify(x).length>MAX)fail('Registro excede el límite');return x}
/** Durable opt-in clinical repository with authenticated roles and encrypted payloads. */
export class HealthClinicStore {
  private readonly db:DatabaseSync
  private readonly dbPath:string
  private key:Buffer|undefined
  private readonly sessions=new Map<string,Session>()
  private readonly patientSessions=new Map<string,PatientPortalSession>()
  constructor(dbPath:string) {
    if(typeof dbPath!=='string'||dbPath===':memory:')fail('La clínica requiere una ruta persistente privada')
    this.dbPath=dbPath
    mkdirSync(dirname(dbPath),{ recursive:true,mode:0o700 })
    // Load experimental SQLite only when an operator actually enables the clinical module.
    // A static import emitted SQLite warnings in every ordinary PHOENIX CLI session on Node 22.
    const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
    this.db=new sqlite.DatabaseSync(dbPath,{ timeout:5000 })
    try {chmodSync(dbPath,0o600)}catch {/* Windows uses directory ACLs */ }
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS health_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS health_staff (username TEXT PRIMARY KEY, org TEXT NOT NULL, role TEXT NOT NULL, salt TEXT NOT NULL, digest TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS health_records (id TEXT PRIMARY KEY, org TEXT NOT NULL, kind TEXT NOT NULL, version INTEGER NOT NULL, iv TEXT NOT NULL, tag TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);'+
      'CREATE INDEX IF NOT EXISTS health_records_org_kind ON health_records(org,kind);'+
      'CREATE TABLE IF NOT EXISTS health_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, org TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, record_id TEXT NOT NULL, happened TEXT NOT NULL, prior_hash TEXT NOT NULL, hash TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS health_reminders (appointment_id TEXT PRIMARY KEY, org TEXT NOT NULL, status TEXT NOT NULL, sender TEXT NOT NULL, provider_id TEXT, started TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS health_patient_access (org TEXT NOT NULL, patient_id TEXT NOT NULL, staff_id TEXT NOT NULL, purpose TEXT NOT NULL, granted_by TEXT NOT NULL, granted_at TEXT NOT NULL, PRIMARY KEY(org,patient_id,staff_id));'+
      'CREATE TABLE IF NOT EXISTS health_attachments (id TEXT PRIMARY KEY, org TEXT NOT NULL, patient_id TEXT NOT NULL, encounter_id TEXT, version INTEGER NOT NULL, iv TEXT NOT NULL, tag TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, uploaded_by TEXT NOT NULL);'+
      'CREATE INDEX IF NOT EXISTS health_attachments_patient ON health_attachments(org,patient_id,created_at);'+
      'CREATE TABLE IF NOT EXISTS health_study_interpretations (id TEXT PRIMARY KEY, org TEXT NOT NULL, patient_id TEXT NOT NULL, source_attachment_id TEXT NOT NULL, version INTEGER NOT NULL, iv TEXT NOT NULL, tag TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, authored_by TEXT NOT NULL);'+
      'CREATE INDEX IF NOT EXISTS health_study_interpretations_patient ON health_study_interpretations(org,patient_id,created_at);'+
      'CREATE TABLE IF NOT EXISTS health_drafts (id TEXT PRIMARY KEY, org TEXT NOT NULL, username TEXT NOT NULL, scope TEXT NOT NULL, version INTEGER NOT NULL, iv TEXT NOT NULL, tag TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS health_patient_portal_invites (digest TEXT PRIMARY KEY, org TEXT NOT NULL, patient_id TEXT NOT NULL, expires_ms INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);'+
      'CREATE INDEX IF NOT EXISTS health_patient_portal_invite_expiration ON health_patient_portal_invites(expires_ms);'+
      'CREATE TABLE IF NOT EXISTS health_patient_portal_accounts (account_id TEXT PRIMARY KEY, org TEXT NOT NULL, patient_id TEXT NOT NULL, salt TEXT NOT NULL, digest TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, UNIQUE(org,patient_id));'+
      'CREATE TABLE IF NOT EXISTS health_patient_portal_publications (org TEXT NOT NULL, patient_id TEXT NOT NULL, kind TEXT NOT NULL, record_id TEXT NOT NULL, published_by TEXT NOT NULL, at TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(org,patient_id,kind,record_id));'+
      'CREATE TABLE IF NOT EXISTS health_patient_submissions (org TEXT NOT NULL, patient_id TEXT NOT NULL, submission_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);'+
      'CREATE INDEX IF NOT EXISTS health_patient_submissions_patient ON health_patient_submissions(org,patient_id,created_at);',
    )
  }
  /**
   * Perform close within the isolated clinical workflow.
   */
  close():void {this.sessions.clear();this.patientSessions.clear();this.key?.fill(0);this.key=undefined;this.db.close()}

  /**
   * Patient portal pilot is an independent, default-disabled authorization
   * domain. Patient credentials NEVER grant a staff role or access to list().
   * Deliver invitations out-of-band, never into the general PHOENIX chat.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param patientId - Patient identifier scoped to the actor's organization.
   * @returns Single-use invitation and its expiration timestamp.
   */
  issuePatientPortalInvite(actor:Actor,patientId:string):{invite:string;expiresAt:string} {
    if(actor.role!=='admin'&&actor.role!=='clinician')fail('Permiso clínico insuficiente')
    this.encryptionKey()
    this.find(actor,'patients',str(patientId,'Paciente',80))
    const invite=randomBytes(32).toString('hex')
    const digest=createHash('sha256').update(invite).digest('hex')
    const expires=Date.now()+15*60_000
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO health_patient_portal_invites VALUES (?,?,?,?,0)')
        .run(digest,actor.org,patientId,expires)
      this.audit(actor,'patient.portal.invite',patientId)
      this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
    return {invite,expiresAt:new Date(expires).toISOString()}
  }

  /**
   * Exchange a single-use, short-lived invitation for independent patient credentials.
   * @param invite - Untrusted invitation token.
   * @param password - New independent patient password.
   * @returns Patient portal account identifier.
   */
  redeemPatientPortalInvite(invite:unknown,password:unknown):{accountId:string} {
    if(typeof invite!=='string'||!/^[a-f0-9]{64}$/u.test(invite))fail('Invitación inválida o caducada')
    const pass=safePassword(password)
    this.encryptionKey()
    const digest=createHash('sha256').update(invite).digest('hex')
    const record=this.db.prepare('SELECT org,patient_id AS patientId,expires_ms AS expiresMs,used FROM health_patient_portal_invites WHERE digest=?')
      .get(digest) as {org:string;patientId:string;expiresMs:number;used:number}|undefined
    if(!record||record.used!==0||record.expiresMs<=Date.now())fail('Invitación inválida o caducada')
    const accountId=randomBytes(16).toString('hex')
    const salt=randomBytes(16).toString('hex')
    const digestPassword=hash(pass,salt)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const consumed=this.db.prepare('UPDATE health_patient_portal_invites SET used=1 WHERE digest=? AND used=0 AND expires_ms>?')
        .run(digest,Date.now())
      if(Number(consumed.changes)!==1)fail('Invitación inválida o caducada')
      this.db.prepare('DELETE FROM health_patient_portal_accounts WHERE org=? AND patient_id=?')
        .run(record.org,record.patientId)
      this.db.prepare('INSERT INTO health_patient_portal_accounts VALUES (?,?,?,?,?,1)')
        .run(accountId,record.org,record.patientId,salt,digestPassword)
      this.audit({username:'patient-portal',role:'reception',org:record.org},'patient.portal.redeem',record.patientId)
      this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
    // Existing sessions cannot outlive credential rotation.
    for(const [token,s] of this.patientSessions) {
      if(s.org===record.org&&s.patientId===record.patientId)this.patientSessions.delete(token)
    }
    return {accountId}
  }

  /**
   * Patient account authentication is intentionally independent from staff login.
   * @param accountId - Patient portal account identifier.
   * @param password - Patient-supplied password.
   * @returns New session cookie and CSRF token.
   */
  loginPatientPortal(accountId:unknown,password:unknown):{cookie:string;csrf:string} {
    if(typeof accountId!=='string'||!/^[a-f0-9]{32}$/u.test(accountId))fail('Credenciales incorrectas')
    const pass=str(password,'Contraseña',256)
    this.encryptionKey()
    const row=this.db.prepare('SELECT * FROM health_patient_portal_accounts WHERE account_id=?')
      .get(accountId) as {account_id:string;org:string;patient_id:string;salt:string;digest:string;enabled:number}|undefined
    const actual=hash(pass,row?.salt??'00000000000000000000000000000000')
    if(!row||row.enabled!==1||!eq(actual,row.digest))fail('Credenciales incorrectas')
    this.verifyAudit()
    for(const [token,s] of this.patientSessions)if(s.expires<=Date.now())this.patientSessions.delete(token)
    if(this.patientSessions.size>=64)fail('Demasiadas sesiones de pacientes activas')
    const cookie=randomBytes(32).toString('hex')
    const csrf=randomBytes(24).toString('hex')
    this.patientSessions.set(cookie,{accountId,org:row.org,patientId:row.patient_id,csrf,expires:Date.now()+4*3600_000})
    this.audit({username:'patient-portal',role:'reception',org:row.org},'patient.portal.login',row.patient_id)
    return {cookie,csrf}
  }

  /**
   * Internal-only identity. HTTP responses must not echo patient IDs or session secrets.
   * @param cookie - Patient portal session cookie, independent of staff credentials.
   * @param csrf - Patient portal CSRF token required for writes.
   * @param write - Whether the request changes state and must pass CSRF validation.
   * @returns CSRF token for the validated active session.
   */
  patientPortalSession(cookie:string|undefined,csrf?:string,write=false):{csrf:string} {
    const session=cookie?this.patientSessions.get(cookie):undefined
    if(!session||Date.now()>=session.expires||!this.key)fail('Sesión del paciente caducada')
    if(write&&(!csrf||csrf!==session.csrf))fail('Protección CSRF: solicitud rechazada')
    const active=this.db.prepare('SELECT 1 FROM health_patient_portal_accounts WHERE account_id=? AND org=? AND patient_id=? AND enabled=1')
      .get(session.accountId,session.org,session.patientId)
    if(!active)fail('Cuenta del paciente revocada')
    return {csrf:session.csrf}
  }

  /**
   * Invalidate the supplied patient session without affecting staff sessions.
   * @param cookie - Patient portal session cookie, independent of staff credentials.
   */
  logoutPatientPortal(cookie:string|undefined):void {
    if(cookie)this.patientSessions.delete(cookie)
  }

  /**
   * Only explicitly released appointments/prescriptions, never entire EHR or notes.
   * @param cookie - Patient portal session cookie, independent of staff credentials.
   * @returns Patient-visible released appointment and prescription records.
   */
  patientPortalFeed(cookie:string|undefined):readonly RecordData[] {
    this.patientPortalSession(cookie)
    const session=this.patientSessions.get(cookie!)!
    const released=this.db.prepare(
      'SELECT kind,record_id AS recordId FROM health_patient_portal_publications WHERE org=? AND patient_id=? AND active=1 ORDER BY at DESC LIMIT 80',
    ).all(session.org,session.patientId) as {kind:string;recordId:string}[]
    const result:RecordData[]=[]
    for(const release of released) {
      if(release.kind!=='appointments'&&release.kind!=='prescriptions')continue
      const row=this.db.prepare('SELECT * FROM health_records WHERE id=? AND org=? AND kind=?')
        .get(release.recordId,session.org,release.kind) as Row|undefined
      if(!row)continue
      const value=this.open(row)
      if(value.patientId!==session.patientId)continue
      if(release.kind==='appointments') {
        result.push({kind:'appointment',at:value.startsAt,status:value.status,practitioner:value.practitioner})
      }else if(value.status==='prescribed'){
        result.push({kind:'prescription',medication:value.medication,directions:value.directions,status:'prescribed'})
      }
    }
    return result
  }

  /**
   * Patient-authored preconsultation is encrypted, patient-scoped, and never
   * merged into verified medical history without a professional review.
   * @param cookie - Patient portal session cookie, independent of staff credentials.
   * @param csrf - Patient portal CSRF token required for writes.
   * @param input - Untrusted patient-authored preconsultation answers.
   * @returns Submission identifier, creation time and pending-review status.
   */
  patientPortalSubmitIntake(cookie:string|undefined,csrf:string|undefined,input:unknown):{
    id:string;createdAt:string;status:'pending-review'
  }{
    this.patientPortalSession(cookie,csrf,true)
    const session=this.patientSessions.get(cookie!)!
    const x=obj(input)
    const fields=['complaint','timeline','symptoms','medications','allergies','questions'] as const
    if(Object.keys(x).some(key=>!fields.includes(key as typeof fields[number])))
      fail('Campo de preconsulta no permitido')
    const answers:RecordData={}
    for(const key of fields){
      const value=x[key]
      if(value===undefined||value===null||value==='')continue
      if(typeof value!=='string'||value.length>1600||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
        fail('Respuesta de preconsulta inválida')
      if(value.trim())answers[key]=value.trim()
    }
    if(typeof answers.complaint!=='string')fail('El motivo de consulta es necesario')
    const count=this.db.prepare(
      "SELECT COUNT(*) AS total FROM health_patient_submissions WHERE org=? AND patient_id=?",
    ).get(session.org,session.patientId) as {total:number}
    if(count.total>=500)fail('Capacidad de preconsultas de esta cuenta alcanzada; contacte su clínica')
    const id=randomUUID(),createdAt=new Date().toISOString()
    const data:RecordData={patientId:session.patientId,answers,
      status:'pending-review',submittedAt:createdAt,source:'patient-portal'}
    const encrypted=this.seal(id,session.org,'patient-submission',1,data)
    this.db.exec('BEGIN IMMEDIATE')
    try{
      this.db.prepare('INSERT INTO health_records VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id,session.org,'patient-submission',1,encrypted.iv,encrypted.tag,
          encrypted.payload,createdAt,createdAt)
      this.db.prepare('INSERT INTO health_patient_submissions VALUES (?,?,?,?)')
        .run(session.org,session.patientId,id,createdAt)
      this.audit({username:'portal-paciente:'+session.accountId.slice(0,8),
        role:'reception',org:session.org},'patient.portal.intake',id)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    return {id,createdAt,status:'pending-review'}
  }

  /**
   * A patient can inspect only their own previously submitted preconsultations.
   * @param cookie - Patient portal session cookie, independent of staff credentials.
   * @returns Patient-scoped submission summaries.
   */
  patientPortalIntakes(cookie:string|undefined):readonly RecordData[]{
    this.patientPortalSession(cookie)
    const session=this.patientSessions.get(cookie!)!
    const rows=this.db.prepare(
      "SELECT r.* FROM health_records r JOIN health_patient_submissions s ON s.submission_id=r.id WHERE s.org=? AND s.patient_id=? AND r.org=? AND r.kind='patient-submission' ORDER BY s.created_at DESC LIMIT 25",
    ).all(session.org,session.patientId,session.org) as Row[]
    return rows.map(row=>({row,data:this.open(row)}))
      .filter(x=>x.data.patientId===session.patientId)
      .map(x=>({id:x.row.id,createdAt:x.row.created_at,status:x.data.status,
        complaint:(x.data.answers as RecordData)?.complaint}))
  }

  /**
   * Read only submissions for a clinician's authorized patient.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param patientId - Patient identifier scoped to the actor's organization.
   * @returns Versioned preconsultation records visible to the authorized professional.
   */
  patientIntakes(actor:Actor,patientId:string):readonly RecordData[]{
    if(!['clinician','psychologist'].includes(actor.role))fail('Profesional asistencial requerido')
    const id=str(patientId,'Paciente',80)
    this.find(actor,'patients',id)
    const rows=this.db.prepare(
      "SELECT r.* FROM health_records r JOIN health_patient_submissions s ON s.submission_id=r.id WHERE s.org=? AND s.patient_id=? AND r.org=? AND r.kind='patient-submission' ORDER BY s.created_at DESC LIMIT 30",
    ).all(actor.org,id,actor.org) as Row[]
    return rows.map(row=>({row,data:this.open(row)}))
      .filter(x=>x.data.patientId===id)
      .map(x=>({id:x.row.id,version:x.row.version,createdAt:x.row.created_at,...x.data}))
  }

  /**
   * Acknowledge patient statements without turning them into verified diagnoses.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param submissionId - Patient submission identifier.
   * @param version - Expected current record version for optimistic concurrency.
   * @returns Updated submission record with acknowledgement and incremented version.
   */
  reviewPatientIntake(actor:Actor,submissionId:string,version:number):RecordData{
    if(!['clinician','psychologist'].includes(actor.role))fail('Profesional asistencial requerido')
    if(!Number.isSafeInteger(version)||version<1)fail('Versión de preconsulta inválida')
    const id=str(submissionId,'Preconsulta',80)
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const row=this.db.prepare(
        "SELECT * FROM health_records WHERE id=? AND org=? AND kind='patient-submission'",
      ).get(id,actor.org) as Row|undefined
      if(!row)fail('Preconsulta no disponible')
      const record=this.open(row)
      this.find(actor,'patients',str(record.patientId,'Paciente',80))
      if(record.status!=='pending-review')fail('Preconsulta ya revisada')
      if(row.version!==version)fail('Conflicto de edición: actualice la preconsulta')
      const next={...record,status:'reviewed',reviewedBy:actor.username,
        reviewedAt:new Date().toISOString(),verifiedHistoryTransfer:false}
      const sealed=this.seal(id,actor.org,'patient-submission',version+1,next)
      const updated=this.db.prepare(
        "UPDATE health_records SET version=?,iv=?,tag=?,payload=?,updated_at=? WHERE id=? AND org=? AND kind='patient-submission' AND version=?",
      ).run(version+1,sealed.iv,sealed.tag,sealed.payload,next.reviewedAt,
        id,actor.org,version)
      if(Number(updated.changes)!==1)fail('Conflicto de revisión')
      this.audit(actor,'patient.intake.reviewed',id)
      this.db.exec('COMMIT')
      return {id,version:version+1,...next}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }

  /**
   * Publish narrowly reviewed records, with real care relationship + audit.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param kind - Permitted appointment or prescription record kind.
   * @param recordId - Reviewed record identifier.
   */
  publishPatientPortalItem(actor:Actor,kind:string,recordId:string):void {
    if(actor.role!=='clinician'||!['appointments','prescriptions'].includes(kind))
      fail('Permiso profesional requerido')
    const item=this.find(actor,kind as Kind,str(recordId,'Registro',80)).data
    const patientId=str(item.patientId,'Paciente',80)
    this.find(actor,'patients',patientId)
    if(kind==='appointments'&&item.practitioner!==actor.username)
      fail('Solo el profesional responsable puede publicar la cita')
    if(kind==='prescriptions'&&(item.signedBy!==actor.username||item.status!=='prescribed'))
      fail('Solo la receta firmada por su profesional puede publicarse')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO health_patient_portal_publications VALUES (?,?,?,?,?,?,1) ON CONFLICT(org,patient_id,kind,record_id) DO UPDATE SET active=1,published_by=excluded.published_by,at=excluded.at')
        .run(actor.org,patientId,kind,recordId,actor.username,new Date().toISOString())
      this.audit(actor,'patient.portal.publish',recordId)
      this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }

  /**
   * Revocation invalidates portal credentials, pending invites and all releases.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param patientId - Patient identifier scoped to the actor's organization.
   */
  revokePatientPortalAccess(actor:Actor,patientId:string):void {
    if(actor.role!=='admin'&&actor.role!=='clinician')fail('Permiso clínico insuficiente')
    this.find(actor,'patients',str(patientId,'Paciente',80))
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM health_patient_portal_accounts WHERE org=? AND patient_id=?').run(actor.org,patientId)
      this.db.prepare('DELETE FROM health_patient_portal_invites WHERE org=? AND patient_id=?').run(actor.org,patientId)
      this.db.prepare('UPDATE health_patient_portal_publications SET active=0 WHERE org=? AND patient_id=?').run(actor.org,patientId)
      this.audit(actor,'patient.portal.revoke',patientId)
      this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
    for(const [token,s] of this.patientSessions)
      if(s.org===actor.org&&s.patientId===patientId)this.patientSessions.delete(token)
  }

  private meta(name:string):string|undefined {
    return (this.db.prepare('SELECT value FROM health_meta WHERE name=?').get(name) as { value:string }|undefined)?.value
  }
  /**
   * Perform initialized within the isolated clinical workflow.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  initialized():boolean {return this.meta('salt')!==undefined}
  /**
   * Nonclinical institution branding, served only by the loopback clinical Host.
   * @returns Stored institution logo data URL or null if unset.
   */
  brandingLogo():string|null {return this.meta('branding-logo')??null}
  /**
   * Validate and persist institution branding under administrator authorization.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param logoDataUrl - Untrusted logo data URL, validated before storage.
   * @returns Updated logo data URL or null when cleared.
   */
  setBranding(actor:ClinicActor,logoDataUrl:unknown):string|null {
    if(actor.role!=='admin')fail('Acceso administrativo requerido')
    const logo=safeClinicLogo(logoDataUrl)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if(logo===null)this.db.prepare("DELETE FROM health_meta WHERE name='branding-logo'").run()
      else this.db.prepare("INSERT INTO health_meta(name,value) VALUES ('branding-logo',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value").run(logo)
      this.audit(actor,'clinic.branding.update','branding')
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    return logo
  }
  /** Bootstrap must be accepted only from a loopback peer on a loopback-bound Host. */
  /**
   * Perform initialize within the isolated clinical workflow.
   * @param username - Validated username input for this clinical operation.
   * @param password - Validated password input for this clinical operation.
   * @param organization - Validated organization input for this clinical operation.
   * @param logoDataUrl - Optional institution logo data URL.
   */
  initialize(username:unknown,password:unknown,organization:unknown,logoDataUrl?:unknown):void {
    if(this.initialized())fail('La clínica ya fue configurada')
    const user=str(username,'Usuario',80);if(!/^[a-zA-Z][a-zA-Z0-9._-]{2,79}$/u.test(user))fail('Usuario inválido')
    const pass=safePassword(password),org=str(organization,'Institución',100)
    const logo=safeClinicLogo(logoDataUrl)
    const salt=randomBytes(16).toString('hex'), staffSalt=randomBytes(16).toString('hex')
    const key=scryptSync(pass,Buffer.from(salt,'hex'),32)
    const verify=createHmac('sha256',key).update('PHOENIX-HEALTH-v1').digest('hex')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if(this.initialized())fail('La clínica ya fue configurada')
      this.db.prepare('INSERT INTO health_meta VALUES (?,?)').run('salt',salt)
      this.db.prepare('INSERT INTO health_meta VALUES (?,?)').run('verify',verify)
      this.db.prepare('INSERT INTO health_staff VALUES (?,?,?,?,?)').run(user,org,'admin',staffSalt,hash(pass,staffSalt))
      if(logo!==null)this.db.prepare("INSERT INTO health_meta(name,value) VALUES ('branding-logo',?)").run(logo)
      this.db.exec('COMMIT');this.key=key
    }catch(e){this.db.exec('ROLLBACK');key.fill(0);throw e}
  }
  /**
   * Perform login within the isolated clinical workflow.
   * @param username - Validated username input for this clinical operation.
   * @param password - Validated password input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  login(username:unknown,password:unknown):{ cookie:string;csrf:string;actor:Actor } {
    const user=str(username,'Usuario',80),pass=str(password,'Contraseña',256)
    const s=this.db.prepare('SELECT * FROM health_staff WHERE username=?').get(user) as Staff|undefined
    // Same KDF work on bad usernames to avoid trivial timing enumeration.
    const salt=s?.salt??'00000000000000000000000000000000'
    const expected=s?.digest??'0'.repeat(64)
    if(!eq(hash(pass,salt),expected)||!s)fail('Credenciales incorrectas')
    if(this.key===undefined){
      if(s.role!=='admin')fail('El administrador debe desbloquear la clínica tras reiniciar el Host')
      const derived=scryptSync(pass,Buffer.from(this.meta('salt')??'','hex'),32)
      const proof=createHmac('sha256',derived).update('PHOENIX-HEALTH-v1').digest('hex')
      if(!eq(proof,this.meta('verify')??'')){derived.fill(0);fail('No se pudo desbloquear el expediente cifrado')}
      this.key=derived
    }
    this.verifyAudit()
    const cookie=randomBytes(32).toString('hex'),csrf=randomBytes(24).toString('hex')
    for(const [id,entry] of this.sessions){if(entry.expires<Date.now())this.sessions.delete(id)}
    if(this.sessions.size>=128)fail('Demasiadas sesiones clínicas activas')
    this.sessions.set(cookie,{ actor:{ username:s.username,org:s.org,role:s.role },csrf,expires:Date.now()+8*3600_000 })
    return { cookie,csrf,actor:{ username:s.username,org:s.org,role:s.role } }
  }
  /**
   * Perform session within the isolated clinical workflow.
   * @param cookie - Validated cookie input for this clinical operation.
   * @param csrf - Validated csrf input for this clinical operation.
   * @param mutation - Validated mutation input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  session(cookie:string|undefined,csrf?:string,mutation=false):{ actor:Actor;csrf:string } {
    const s=cookie?this.sessions.get(cookie):undefined
    if(!s||Date.now()>s.expires||!this.key)fail('Sesión clínica caducada')
    if(mutation&&(!csrf||csrf!==s.csrf))fail('Protección CSRF: solicitud rechazada')
    return { actor:{ ...s.actor },csrf:s.csrf }
  }
  /**
   * Perform logout within the isolated clinical workflow.
   * @param cookie - Validated cookie input for this clinical operation.
   */
  logout(cookie:string|undefined):void {if(cookie)this.sessions.delete(cookie)}
  /**
   * Perform staff within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  staff(actor:Actor):readonly { username:string;role:Role;org:string }[]{
    if(actor.role!=='admin')fail('Acceso administrativo requerido')
    return (this.db.prepare('SELECT username,role,org FROM health_staff WHERE org=? ORDER BY username').all(actor.org) as Staff[])
      .map(x=>({ username:x.username,role:x.role,org:x.org }))
  }
  /**
   * Perform createStaff within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param value - Validated value input for this clinical operation.
   */
  createStaff(actor:Actor,value:unknown):void {
    if(actor.role!=='admin')fail('Acceso administrativo requerido')
    const x=obj(value),username=str(x.username,'Usuario',80),pass=safePassword(x.password),role=str(x.role,'Rol',40) as Role
    if(!ROLES.has(role)||role==='admin'||!(/^[a-zA-Z][a-zA-Z0-9._-]{2,79}$/u.test(username)))
      fail('Usuario o rol inválido: nuevas cuentas administradoras requieren gestión de claves')
    const salt=randomBytes(16).toString('hex')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO health_staff VALUES (?,?,?,?,?)').run(username,actor.org,role,salt,hash(pass,salt))
      this.audit(actor,'staff.create',username)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  private encryptionKey():Buffer {if(!this.key)fail('Expediente clínico bloqueado');return this.key}
  private seal(id:string,org:string,kind:Kind|'attachment'|'draft'|'study-interpretation'|'patient-submission',version:number,data:RecordData):{ iv:string;tag:string;payload:string } {
    const iv=randomBytes(12),key=this.encryptionKey(),cipher=createCipheriv('aes-256-gcm',key,iv)
    cipher.setAAD(Buffer.from([id,org,kind,String(version)].join(':')))
    const raw=Buffer.from(JSON.stringify(data),'utf8')
    const encrypted=Buffer.concat([cipher.update(raw),cipher.final()])
    return { iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex'),payload:encrypted.toString('base64') }
  }
  private open(row:Row):RecordData {
    const decipher=createDecipheriv('aes-256-gcm',this.encryptionKey(),Buffer.from(row.iv,'hex'))
    decipher.setAAD(Buffer.from([row.id,row.org,row.kind,String(row.version)].join(':')))
    decipher.setAuthTag(Buffer.from(row.tag,'hex'))
    const payload=Buffer.concat([decipher.update(Buffer.from(row.payload,'base64')),decipher.final()]).toString('utf8')
    return obj(JSON.parse(payload) as unknown)
  }
  /** Consistent, locally encrypted recovery point generated by SQLite's online backup API. */
  /**
   * Perform backup within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  async backup(actor:Actor):Promise<{ name:string;records:number }> {
    if(actor.role!=='admin')fail('Acceso administrativo requerido')
    this.encryptionKey()
    const directory=join(dirname(this.dbPath),'backups')
    mkdirSync(directory,{ recursive:true,mode:0o700 })
    const name='clinic-'+Date.now().toString(36)+'-'+randomBytes(6).toString('hex')+'.sqlite'
    const path=join(directory,name)
    const sqlite=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
    await sqlite.backup(this.db,path)
    chmodSync(path,0o600)
    const check=new sqlite.DatabaseSync(path,{ readOnly:true })
    let records=0
    try{
      const status=check.prepare('PRAGMA integrity_check').get() as { integrity_check:string }
      if(status.integrity_check!=='ok')fail('Integridad de la copia no confirmada')
      const count=check.prepare('SELECT COUNT(*) AS records FROM health_records').get() as { records:number }
      records=count.records
    }finally{check.close()}
    this.audit(actor,'backup.create',name)
    return { name,records }
  }
  /**
   * Perform backups within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  backups(actor:Actor):readonly string[] {
    if(actor.role!=='admin')fail('Acceso administrativo requerido')
    try {return readdirSync(join(dirname(this.dbPath),'backups')).filter(x=>/^clinic-[0-9a-z]+-[0-9a-f]{12}\.sqlite$/u.test(x))}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error}
  }
  /** Staff-patient care links are mandatory for clinical roles; membership alone never grants access. */
  private hasPatient(actor:Actor,patientId:string):boolean {
    if(!['clinician','psychologist','nurse'].includes(actor.role))return true
    return this.db.prepare('SELECT 1 FROM health_patient_access WHERE org=? AND patient_id=? AND staff_id=?')
      .get(actor.org,patientId,actor.username)!==undefined
  }
  private requirePatient(actor:Actor,patientId:string):void {
    if(!this.hasPatient(actor,patientId))fail('Paciente no asignado a este profesional')
  }
  /** An authorized reception/admin explicitly assigns an existing patient to a professional. */
  /**
   * Perform assignPatient within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param patientId - Validated patientId input for this clinical operation.
   * @param username - Validated username input for this clinical operation.
   * @param purpose - Validated purpose input for this clinical operation.
   */
  assignPatient(actor:Actor,patientId:string,username:string,purpose:string):void {
    if(actor.role!=='admin'&&actor.role!=='reception')fail('Solo admisión o administración puede asignar pacientes')
    const patient=this.db.prepare("SELECT id FROM health_records WHERE id=? AND org=? AND kind='patients'").get(patientId,actor.org)
    if(!patient)fail('Paciente inexistente en esta institución')
    const staff=this.db.prepare('SELECT org,role FROM health_staff WHERE username=?').get(username) as { org:string;role:Role }|undefined
    if(!staff||staff.org!==actor.org||!['clinician','psychologist','nurse'].includes(staff.role))fail('Profesional no autorizado en la institución')
    const reason=str(purpose,'Motivo asistencial',160)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT OR REPLACE INTO health_patient_access VALUES (?,?,?,?,?,?)')
        .run(actor.org,patientId,username,reason,actor.username,new Date().toISOString())
      this.audit(actor,'patient.assign',patientId)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  /**
   * Perform revokePatient within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param patientId - Validated patientId input for this clinical operation.
   * @param username - Validated username input for this clinical operation.
   */
  revokePatient(actor:Actor,patientId:string,username:string):void {
    if(actor.role!=='admin'&&actor.role!=='reception')fail('Acceso denegado')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result=this.db.prepare('DELETE FROM health_patient_access WHERE org=? AND patient_id=? AND staff_id=?')
        .run(actor.org,patientId,username)
      if(Number(result.changes)!==1)fail('Asignación inexistente')
      this.audit(actor,'patient.revoke',patientId)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  /**
   * Perform assignments within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  assignments(actor:Actor):readonly RecordData[] {
    if(actor.role!=='admin'&&actor.role!=='reception')fail('Acceso denegado')
    return this.db.prepare('SELECT patient_id AS patientId,staff_id AS staffId,purpose,granted_by AS grantedBy,granted_at AS grantedAt FROM health_patient_access WHERE org=? ORDER BY granted_at DESC LIMIT 500').all(actor.org)
  }
  private access(actor:Actor,kind:Kind,write=false):void {
    if(!TYPES.has(kind)||!(write?WRITE:READ)[kind].includes(actor.role))fail('Permiso clínico insuficiente')
  }
  /** Psychotherapy disclosures require exact note authorship even for administrators and nurses. */
  private mayReadEncounter(actor:Actor,data:RecordData):boolean {
    const restricted=data.confidentialPsychotherapy===true ||
      /(?:psic[oó]log|psycholog|psicoterapi|psychiatr|psiquiatr)/iu.test(typeof data.specialty==='string'?data.specialty:'')
    if(restricted)return (actor.role==='psychologist'||actor.role==='clinician')&&data.practitioner===actor.username
    return actor.role==='admin'||actor.role==='nurse'||data.practitioner===actor.username
  }
  private find(actor:Actor,kind:Kind,id:string):{ row:Row;data:RecordData } {
    const row=this.db.prepare('SELECT * FROM health_records WHERE id=? AND org=? AND kind=?').get(id,actor.org,kind) as Row|undefined
    if(!row)fail('Registro inexistente o fuera de institución')
    const data=this.open(row)
    if(kind==='patients')this.requirePatient(actor,id)
    else if(typeof data.patientId==='string')this.requirePatient(actor,data.patientId)
    if(kind==='encounters'&&!this.mayReadEncounter(actor,data))fail('Acceso al episodio no autorizado')
    if(kind==='orders'&&actor.role==='lab'&&data.modality!=='laboratory')fail('Orden no autorizada')
    if(kind==='orders'&&actor.role==='radiology'&&data.modality!=='imaging')fail('Orden no autorizada')
    return { row,data }
  }
  /** Billing may locate a patient for an invoice but never receives demographics or clinical notes. */
  /**
   * Perform patientOptions within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  patientOptions(actor:Actor):readonly { id:string;name:string }[] {
    if(!['billing','admin','reception'].includes(actor.role))fail('Acceso al directorio restringido')
    const rows=this.db.prepare("SELECT * FROM health_records WHERE org=? AND kind='patients' ORDER BY created_at DESC LIMIT 500")
      .all(actor.org) as Row[]
    return rows.map(row=>({ id:row.id,name:str(this.open(row).name,'Nombre',160) }))
  }
  /**
   * Perform list within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param kind - Validated kind input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  list(actor:Actor,kind:Kind):readonly RecordData[] {
    this.access(actor,kind)
    const rows=this.db.prepare('SELECT * FROM health_records WHERE org=? AND kind=? ORDER BY created_at DESC LIMIT 500').all(actor.org,kind) as Row[]
    return rows.map((row):RecordData=>({
      id:row.id,version:row.version,createdAt:row.created_at,updatedAt:row.updated_at,...this.open(row),
    }))
      .filter(item=>this.hasPatient(actor,kind==='patients'?String(item.id):typeof item.patientId==='string'?item.patientId:''))
      .filter(item=>kind!=='orders'||actor.role!=='lab'&&actor.role!=='radiology'||
        item.modality===(actor.role==='lab'?'laboratory':'imaging'))
      .filter(item=>kind!=='encounters'||this.mayReadEncounter(actor,item))
  }

  /**
   * Clinician-scoped longitudinal projection from the single encrypted clinical
   * repository. This endpoint never exports PHI to the model or other HealthIA stores.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param patientId - Patient identifier scoped to the actor's organization.
   * @returns Authorized longitudinal clinical context, limited by role and care relationship.
   */
  patientContext(actor:Actor,patientId:string):RecordData {
    if(actor.role!=='clinician'&&actor.role!=='psychologist')
      fail('Solo profesionales asistenciales pueden consultar la continuidad clínica')
    const id=str(patientId,'Paciente',80)
    const selected=this.find(actor,'patients',id)
    const patient={id:selected.row.id,version:selected.row.version,
      createdAt:selected.row.created_at,updatedAt:selected.row.updated_at,...selected.data}
    const encounters=this.list(actor,'encounters').filter(item=>item.patientId===id)
    const allowedEncounterIds=new Set(encounters.map(item=>String(item.id)))
    const scoped=(kind:Kind):RecordData[]=>this.list(actor,kind)
      .filter(item=>item.patientId===id)
      .filter(item=>typeof item.encounterId!=='string'||allowedEncounterIds.has(item.encounterId))
    const orders=actor.role==='clinician'?scoped('orders'):[]
    const prescriptions=actor.role==='clinician'?scoped('prescriptions'):[]
    const observations=actor.role==='clinician'?scoped('observations'):[]
    const followups=scoped('followups')
    const appointments=scoped('appointments')
    const attachments=this.listAttachments(actor,id)
    const ordered:RecordData[]=[...encounters.map(item=>({...item,kind:'encounter'})),
      ...orders.map(item=>({...item,kind:'order'})),
      ...prescriptions.map(item=>({...item,kind:'prescription'})),
      ...observations.map(item=>({...item,kind:'observation'})),
      ...followups.map(item=>({...item,kind:'followup'})),
      ...attachments.map(item=>({...item,kind:'attachment'}))]
    ordered.sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')))
    const pendingOrders=orders.filter(item=>item.status!=='reviewed')
    const pendingFollowups=followups.filter(item=>item.status==='pending')
    return {patient,encounters,orders,prescriptions,observations,followups,appointments,
      attachments,timeline:ordered.slice(0,400),
      pending:{orders:pendingOrders.length,followups:pendingFollowups.length,
        attachments:attachments.filter(item=>item.reviewStatus==='pending').length}}
  }

  /**
   * Explicit clinician request for a clinical narrative suggestion.
   * No model, chat, persistence or external connector is involved. The output
   * may be used only inside the same authenticated /health clinical session.
   */
  /**
   * Authorize a transient field refinement without reading unrelated patient fields.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param id - Encounter identifier resolved inside the authorized clinical repository.
   * @param version - Expected current record version for optimistic concurrency.
   */
  assertClinicalEditorModel(actor:Actor,id:string,version:number):void {
    if(actor.role!=='clinician')fail('Profesional clínico requerido')
    const target=this.find(actor,'encounters',str(id,'Consulta',80))
    if(target.data.practitioner!==actor.username||target.data.status!=='draft'
      ||target.data.confidentialPsychotherapy===true||target.row.version!==version)
      fail('Consulta no editable, reservada o modificada')
  }

  /**
   * Bounded clinical context, resolved from the authorized encounter, never a client patient ID.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param id - Encounter identifier resolved inside the authorized clinical repository.
   * @param version - Expected current record version for optimistic concurrency.
   * @returns Bounded recent clinical context and explicit limitations.
   */
  clinicalEditorContext(actor:Actor,id:string,version:number):RecordData {
    this.assertClinicalEditorModel(actor,id,version)
    const encounter=this.find(actor,'encounters',id).data
    const patientId=str(encounter.patientId,'Paciente',80)
    const context=this.patientContext(actor,patientId)
    const patient=context.patient as RecordData
    const pick=(item:RecordData,keys:readonly string[]):RecordData=>Object.fromEntries(
      keys.filter(key=>item[key]!==undefined).map(key=>[key,item[key]]))
    const rows=(key:string,keys:readonly string[],limit:number):RecordData[]=>{
      const list=context[key]
      if(!Array.isArray(list))return []
      return list.filter(item=>item&&typeof item==='object'&&item.id!==id&&item.confidentialPsychotherapy!==true)
        .sort((a,b)=>String(b.createdAt??'').localeCompare(String(a.createdAt??'')))
        .slice(0,limit).map(item=>pick(item as RecordData,keys))
    }
    const birth=typeof patient.dateOfBirth==='string'?new Date(patient.dateOfBirth):null
    const now=new Date()
    const age=birth&&Number.isFinite(birth.getTime())?now.getUTCFullYear()-birth.getUTCFullYear()
      -(now.toISOString().slice(5,10)<birth.toISOString().slice(5,10)?1:0):null
    return {demographics:{age,sexAtBirth:patient.sexAtBirth??null},
      longitudinal:pick(patient,['medicalHistory','medicalHistoryReview','allergyReview']),
      interviewAnswers:encounter.interviewAnswers??{},
      recentEncounters:rows('encounters',['createdAt','complaint','status','assessment','plan'],3),
      observations:rows('observations',['display','value','unit','effectiveAt','source','status','referenceLow','referenceHigh'],12),
      studies:rows('orders',['createdAt','description','result','status'],5),
      prescriptions:rows('prescriptions',['createdAt','medication','directions','status'],5),
      scope:'Limited recent records; not the complete chart. Prior values are not current measurements.'}
  }

  /**
   * Compose a local unreviewed narrative from recorded clinical facts for an authorized professional.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param id - Encounter identifier resolved inside the authorized clinical repository.
   * @returns Note proposal with encounter identity, revision and local-model eligibility.
   */
  suggestClinicalNote(actor:Actor,id:string):ClinicalNoteProposal & {readonly encounterId:string;readonly encounterVersion:number;readonly mayUseLocalModel:boolean} {
    if(actor.role!=='clinician'&&actor.role!=='psychologist')
      fail('Profesional clínico requerido')
    const target=this.find(actor,'encounters',str(id,'Consulta',80))
    const encounter=target.data
    if(encounter.practitioner!==actor.username)fail('Consulta ajena al profesional')
    if(encounter.status==='signed')fail('Consulta firmada: se requiere adenda')
    const draft=composeProtectedClinicalNote({
      complaint:encounter.complaint as string,
      answers:encounter.interviewAnswers??{},
      history:encounter.history??'',
      exam:encounter.exam??'',
      assessment:encounter.assessment??'',
      plan:encounter.plan??'',
    })
    return {...draft,encounterId:target.row.id,encounterVersion:target.row.version,
      mayUseLocalModel:encounter.confidentialPsychotherapy!==true&&actor.role==='clinician'}
  }

  /** Build an authorized deterministic Kira questionnaire without a model call or PHI export. */
  /**
   * Perform interviewGuide within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param id - Validated id input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  interviewGuide(actor:Actor,id:string):ClinicalInterviewGuide {
    if(!['clinician','psychologist'].includes(actor.role))fail('Solo profesional responsable puede orientar la entrevista')
    const encounter=this.find(actor,'encounters',str(id,'Consulta',80)).data
    if(encounter.practitioner!==actor.username)fail('Consulta de otro profesional')
    if(encounter.status==='signed')fail('La consulta ya está firmada')
    const answers=encounter.interviewAnswers
    const answered=answers&&typeof answers==='object'&&!Array.isArray(answers)
      ? Object.keys(answers):[]
    const mode=encounter.mode==='manual'?'professional':encounter.mode==='kira'?'kira':'mixed'
    return localInterviewPlan(String(encounter.complaint).slice(0,500),String(encounter.specialty).slice(0,100),
      mode,answered.filter(key=>/^[a-z_]{1,40}$/u.test(key)).slice(0,50))
  }
  /** Fail closed if the HMAC-linked clinical audit journal has been altered. */
  private verifyAudit():void {
    const history=this.db.prepare('SELECT org,actor,action,record_id,happened,prior_hash,hash FROM health_audit ORDER BY id ASC').all() as
      { org:string;actor:string;action:string;record_id:string;happened:string;prior_hash:string;hash:string }[]
    const previous=new Map<string,string>()
    for(const event of history){
      const expectedPrior=previous.get(event.org)??'genesis'
      if(event.prior_hash!==expectedPrior)fail('Integridad del historial de auditoría comprometida')
      const message=JSON.stringify([event.org,event.actor,event.action,event.record_id,event.happened,event.prior_hash])
      const digest=createHmac('sha256',this.encryptionKey()).update(message).digest('hex')
      if(!eq(event.hash,digest))fail('Integridad del historial de auditoría comprometida')
      previous.set(event.org,event.hash)
    }
  }

  private audit(actor:Actor,action:string,id:string):void {
    const prev=(this.db.prepare('SELECT hash FROM health_audit WHERE org=? ORDER BY id DESC LIMIT 1').get(actor.org) as { hash:string }|undefined)?.hash??'genesis'
    const happened=new Date().toISOString()
    const content=JSON.stringify([actor.org,actor.username,action,id,happened,prev])
    const digest=createHmac('sha256',this.encryptionKey()).update(content).digest('hex')
    this.db.prepare('INSERT INTO health_audit(org,actor,action,record_id,happened,prior_hash,hash) VALUES (?,?,?,?,?,?,?)').run(actor.org,actor.username,action,id,happened,prev,digest)
  }
  /**
   * Perform audits within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  audits(actor:Actor):readonly RecordData[] {
    if(actor.role!=='admin')fail('Acceso administrativo requerido')
    this.verifyAudit()
    return this.db.prepare('SELECT id,org,actor,action,record_id AS recordId,happened FROM health_audit WHERE org=? ORDER BY id DESC LIMIT 500').all(actor.org)
  }
  private insert(actor:Actor,kind:Kind,data:RecordData):RecordData {
    const id=randomUUID(),now=new Date().toISOString(),sealed=this.seal(id,actor.org,kind,1,data)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO health_records VALUES (?,?,?,?,?,?,?,?,?)').run(id,actor.org,kind,1,sealed.iv,sealed.tag,sealed.payload,now,now)
      this.audit(actor,kind+'.create',id);this.db.exec('COMMIT')
    }catch(e){this.db.exec('ROLLBACK');throw e}
    return { id,version:1,createdAt:now,updatedAt:now,...data }
  }
  private modify(actor:Actor,kind:Kind,id:string,expectedVersion:number,apply:(data:RecordData)=>RecordData):RecordData {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const { row,data }=this.find(actor,kind,id)
      if(row.version!==expectedVersion)fail('Conflicto de edición: recarga el registro')
      const next=withLimit(apply(data))
      const version=row.version+1,now=new Date().toISOString(),sealed=this.seal(id,actor.org,kind,version,next)
      const result=this.db.prepare('UPDATE health_records SET version=?, iv=?,tag=?,payload=?,updated_at=? WHERE id=? AND org=? AND kind=? AND version=?')
        .run(version,sealed.iv,sealed.tag,sealed.payload,now,id,actor.org,kind,expectedVersion)
      if(Number(result.changes)!==1)fail('Conflicto de concurrencia')
      // A critical lab/imaging result creates an urgent follow-up in the SAME
      // transaction: the order cannot be critical without a durable work item.
      if(kind==='orders'&&data.status==='ordered'&&next.status==='critical-pending-review'){
        const encounterId=str(next.encounterId,'Consulta de resultado crítico',80)
        const clinicalRow=this.db.prepare(
          'SELECT * FROM health_records WHERE id=? AND org=? AND kind=\'encounters\'',
        ).get(encounterId,actor.org) as Row|undefined
        if(!clinicalRow)fail('Consulta de resultado crítico inexistente')
        const encounter=this.open(clinicalRow)
        const assignedTo=str(encounter.practitioner,'Profesional responsable',80)
        const patientId=str(next.patientId,'Paciente',80)
        if(encounter.patientId!==patientId)fail('Resultado crítico no corresponde al paciente')
        const urgentId=randomUUID()
        const followup:RecordData={
          patientId,assignedTo,dueAt:now,status:'pending',priority:'urgent',
          sourceOrderId:id,origin:'critical-result',
          description:'Resultado crítico pendiente de contacto y gestión asistencial directa.',
        }
        const sealedTask=this.seal(urgentId,actor.org,'followups',1,followup)
        this.db.prepare('INSERT INTO health_records VALUES (?,?,?,?,?,?,?,?,?)')
          .run(urgentId,actor.org,'followups',1,
            sealedTask.iv,sealedTask.tag,sealedTask.payload,now,now)
        this.audit(actor,'critical.followup.created',urgentId)
      }
      this.audit(actor,kind+'.update',id);this.db.exec('COMMIT')
      return { id,version,createdAt:row.created_at,updatedAt:now,...next }
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
  /** A clinician's work-in-progress stays encrypted and outside the general chat. */
  private draftKey(actor:Actor,scope:string):string {
    if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(scope)){
      if(!['clinician','psychologist'].includes(actor.role))fail('Acceso al borrador de consulta no autorizado')
      const encounter=this.find(actor,'encounters',scope).data
      if(encounter.practitioner!==actor.username||encounter.status==='signed')
        fail('Acceso al borrador de consulta no autorizado')
      return createHash('sha256').update(actor.org+'\0'+actor.username+'\0ask:'+scope).digest('hex')
    }
    if(!/^(workspace|patients|encounters|appointments|orders|prescriptions|inventory|invoices|followups|assignments|staff|backups|audit)$/u.test(scope))
      fail('Sección de borrador no permitida')
    return createHash('sha256').update(actor.org+'\0'+actor.username+'\0'+scope).digest('hex')
  }
  /**
   * Retrieve the actor's encrypted draft within the authorized scope.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param scope - Authorized workspace section or encounter draft scope.
   * @returns Draft values, expansion state and update timestamp, or null when absent.
   */
  getClinicalDraft(actor:Actor,scope:string):RecordData|null {
    const id=this.draftKey(actor,scope)
    const row=this.db.prepare('SELECT id,org,version,iv,tag,payload,updated_at FROM health_drafts WHERE id=? AND org=? AND username=? AND scope=?')
      .get(id,actor.org,actor.username,scope) as Omit<Row,'kind'|'created_at'>|undefined
    if(!row)return null
    const draft=this.open({...row,kind:'draft',created_at:row.updated_at})
    return {values:draft.values,expanded:draft.expanded,updatedAt:row.updated_at}
  }
  /**
   * Validate and persist the actor's encrypted workspace or encounter draft.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param scope - Authorized workspace section or encounter draft scope.
   * @param input - Untrusted draft values and expansion state.
   * @returns Timestamp of the committed draft.
   */
  saveClinicalDraft(actor:Actor,scope: string,input:unknown):{savedAt:string} {
    const id=this.draftKey(actor,scope),body=obj(input),incoming=obj(body.values)
    if(/^[0-9a-f-]{36}$/u.test(scope)){
      const encounter=this.find(actor,'encounters',scope)
      if(incoming.encounterVersion!==String(encounter.row.version))
        fail('Conflicto de edición: recarga la consulta')
      if(Object.keys(incoming).some(key=>!['encounterVersion','answerKey','answerText'].includes(key))
        ||typeof incoming.answerKey!=='string'||typeof incoming.answerText!=='string'
        ||incoming.answerText.length>1600||!this.interviewGuide(actor,scope).nextQuestions.some(q=>q.key===incoming.answerKey))
        fail('Borrador de interrogatorio inválido')
    }
    if(Object.keys(incoming).length>100||JSON.stringify(body).length>60_000)
      fail('Borrador clínico demasiado grande')
    const values:Record<string,string|boolean>={}
    for(const [key,value] of Object.entries(incoming)){
      if(!/^[a-z][A-Za-z0-9_-]{0,70}$/u.test(key)||key.includes('pass')||key.startsWith('kira-')
        ||typeof value!=='string'&&typeof value!=='boolean'
        ||typeof value==='string'&&(value.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)))
        fail('Campo de borrador inválido')
      values[key]=value
    }
    if(!Array.isArray(body.expanded)||body.expanded.length>30||
      body.expanded.some(v=>typeof v!=='string'||!/^[a-z][A-Za-z0-9_-]{0,70}$/u.test(v)))
      fail('Secciones del borrador inválidas')
    const expanded=body.expanded as string[],savedAt=new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const old=this.db.prepare('SELECT version FROM health_drafts WHERE id=?').get(id) as {version:number}|undefined
      const version=(old?.version??0)+1
      const sealed=this.seal(id,actor.org,'draft',version,{values,expanded})
      this.db.prepare('INSERT INTO health_drafts(id,org,username,scope,version,iv,tag,payload,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,iv=excluded.iv,tag=excluded.tag,payload=excluded.payload,updated_at=excluded.updated_at')
        .run(id,actor.org,actor.username,scope,version,sealed.iv,sealed.tag,sealed.payload,savedAt)
      this.db.exec('COMMIT')
      return {savedAt}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  /**
   * Delete only the actor's draft for the authorized scope.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param scope - Authorized workspace section or encounter draft scope.
   */
  clearClinicalDraft(actor:Actor,scope:string):void {
    const id=this.draftKey(actor,scope)
    this.db.prepare('DELETE FROM health_drafts WHERE id=? AND org=? AND username=? AND scope=?')
      .run(id,actor.org,actor.username,scope)
  }

  /**
   * Read only the institution's non-PHI intake configuration.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @returns Validated institution template, or default template when not configured.
   */
  getPatientIntakeTemplate(actor:Actor):PatientIntakeTemplate {
    if(!['admin','clinician','reception'].includes(actor.role))fail('Acceso al formulario no autorizado')
    const key='patient-intake:'+createHash('sha256').update(actor.org).digest('hex')
    const saved=this.meta(key)
    if(!saved)return DEFAULT_PATIENT_INTAKE
    const decoded=JSON.parse(saved) as PatientIntakeTemplate
    return parsePatientIntakeTemplate(decoded,decoded.revision)
  }

  /**
   * Versioned operator-only updates; arbitrary code and provider lookups are forbidden.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param input - Untrusted template and revision payload.
   * @returns Validated updated institution intake template.
   */
  updatePatientIntakeTemplate(actor:Actor,input:unknown):PatientIntakeTemplate {
    if(!['admin','clinician'].includes(actor.role))fail('Solo un profesional o administrador configura el formulario')
    const body=obj(input)
    const current=this.getPatientIntakeTemplate(actor)
    if(body.expectedRevision!==current.revision)fail('Formulario modificado por otro usuario: recargar')
    const next=parsePatientIntakeTemplate(body,current.revision+1)
    const key='patient-intake:'+createHash('sha256').update(actor.org).digest('hex')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO health_meta(name,value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value')
        .run(key,JSON.stringify(next))
      this.audit(actor,'patient.intake.configure','template')
      this.db.exec('COMMIT')
      return next
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }

  /** No raw identifier is ever written to search logs or tool telemetry. */
  private scanPatientIdentity(actor:Actor,input:CandidateIdentity):{
    matches:Array<{id:string;name:string;dateOfBirth:string;reason:string}>;restrictedCount:number;
    documentExists:boolean;probableExists:boolean
  } {
    const rows=this.db.prepare("SELECT * FROM health_records WHERE org=? AND kind='patients'")
      .all(actor.org) as Row[]
    const matches:Array<{id:string;name:string;dateOfBirth:string;reason:string}>=[]
    let restrictedCount=0,documentExists=false,probableExists=false
    for(const row of rows){
      const other=this.open(row)
      const reason=patientIdentityMatch(input,other)
      if(!reason)continue
      if(reason==='document')documentExists=true
      else probableExists=true
      if(!this.hasPatient(actor,row.id)){
        restrictedCount++
        continue
      }
      if(matches.length<8){
        matches.push({id:row.id,name:String(other.name).slice(0,160),
          dateOfBirth:String(other.dateOfBirth||''),reason})
      }
    }
    return {matches,restrictedCount,documentExists,probableExists}
  }

  /**
   * Local authenticated, organization-scoped duplicate inspection before registration.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param value - Untrusted candidate demographic and identity fields.
   * @returns Accessible potential duplicates and a count of restricted matches.
   */
  findPatientCandidates(actor:Actor,value:unknown):{
    matches:Array<{id:string;name:string;dateOfBirth:string;reason:string}>;restrictedCount:number
  } {
    this.access(actor,'patients')
    const x=obj(value)
    const name=typeof x.name==='string'?x.name.slice(0,160):''
    const dob=typeof x.dateOfBirth==='string'?x.dateOfBirth.slice(0,24):''
    const doc=validatePatientDocument(x.documentType,x.documentNumber)
    const phone=typeof x.phone==='string'?x.phone.slice(0,35):''
    const email=typeof x.email==='string'?x.email.slice(0,254):''
    if(!doc && !name && !phone && !email)fail('Indique al menos un criterio de búsqueda')
    if((name&&!dob) || (!name && dob))fail('Para buscar por nombre, indique también fecha de nacimiento')
    const matches=this.scanPatientIdentity(actor,{
      name,dateOfBirth:dob,documentType:doc?.documentType,
      documentNumber:doc?.documentNumber,phone,email,
    })
    this.audit(actor,'patient.identity.lookup','directory')
    return {matches:matches.matches,restrictedCount:matches.restrictedCount}
  }

  /**
   * Perform create within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param kind - Validated kind input for this clinical operation.
   * @param value - Validated value input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  create(actor:Actor,kind:Kind,value:unknown):RecordData {
    this.access(actor,kind,true)
    const x=withLimit(value)
    if(kind==='patients'){
      const dob=str(x.dateOfBirth,'Nacimiento',24)
      if(!/^\d{4}-\d{2}-\d{2}$/u.test(dob)||!Number.isFinite(Date.parse(dob))||Date.parse(dob)>Date.now())fail('Fecha de nacimiento inválida')
      const email=typeof x.email==='string'?x.email.trim():''
      if(email&&!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/u.test(email))fail('Correo de paciente inválido')
      const name=str(x.name,'Nombre',160)
      const doc=validatePatientDocument(x.documentType,x.documentNumber)
      const phone=typeof x.phone==='string'?x.phone.trim().slice(0,35):''
      const identity=this.scanPatientIdentity(actor,{
        name,dateOfBirth:dob,documentType:doc?.documentType,documentNumber:doc?.documentNumber,
        phone,email,
      })
      if(identity.documentExists)fail('Este documento ya corresponde a un paciente registrado: busque la ficha existente')
      if(identity.probableExists && x.confirmDistinct!==true)
        fail('Posible duplicado por nombre y nacimiento o contacto: busque la ficha existente antes de crear otra')
      const override=identity.probableExists?str(x.distinctReason,'Motivo de identidad diferente',300):null
      if(override!==null && override.length<12)fail('Explique por qué se trata de una persona diferente')
      const template=this.getPatientIntakeTemplate(actor)
      const customFields=patientIntakeValues(template,x.customFields)
      const sexAtBirth=biologicalSex(x.sexAtBirth)
      const patient=this.insert(actor,kind,{ name,dateOfBirth:dob,
        ...(sexAtBirth===undefined?{}:{sexAtBirth}),
        ...(doc===null?{}:doc),customFields,intakeTemplateRevision:template.revision,
        ...(override===null?{}:{identityReview:{reason:override,reviewedBy:actor.username,
          reviewedAt:new Date().toISOString()}}),
        email:email.slice(0,254),phone,
        notes:typeof x.notes==='string'?x.notes.slice(0,4000):'',
        medicalHistory:{ pastMedical:'',pastSurgical:'',familyHistory:'',currentMedications:'',vaccinations:'',habits:'',problems:'' },
        medicalHistoryReview:null,emailConsent:false,
        emailVerified:false,contactEvidence:null,allergyReview:null })
      if(actor.role==='clinician'){
        // Registering a patient is an explicit treatment relationship for this clinician.
        const newPatientId=str(patient.id,'Paciente creado',80)
        this.db.exec('BEGIN IMMEDIATE')
        try {
          this.db.prepare('INSERT INTO health_patient_access VALUES (?,?,?,?,?,?)')
            .run(actor.org,newPatientId,actor.username,'initial-registration',actor.username,new Date().toISOString())
          this.audit(actor,'patient.self-assign',newPatientId)
          this.db.exec('COMMIT')
        }catch(error){this.db.exec('ROLLBACK');throw error}
      }
      return patient
    }
    if(kind==='encounters'){
      const patientId=str(x.patientId,'Paciente',80);this.find(actor,'patients',patientId)
      return this.insert(actor,kind,{ patientId,practitioner:actor.username,specialty:str(x.specialty,'Especialidad',120),
        complaint:text(x.complaint,'Motivo de consulta',2000),mode:['kira','manual','mixed'].includes(String(x.mode))?x.mode:'mixed',
        confidentialPsychotherapy:actor.role==='psychologist'||/(?:psic[oó]log|psycholog|psicoterapi|psychiatr|psiquiatr)/iu.test(String(x.specialty)),
        history:'',exam:'',assessment:'',plan:'',interviewAnswers:{},status:'draft',
        reviewedVersion:null,signedBy:null,signedAt:null })
    }

    if(kind==='observations'){
      if(actor.role!=='clinician')fail('La observación requiere médico responsable')
      const patientId=str(x.patientId,'Paciente',80)
      this.find(actor,'patients',patientId)
      const encounterId=typeof x.encounterId==='string'&&x.encounterId.trim()
        ?str(x.encounterId,'Consulta',80):null
      if(encounterId){
        const encounter=this.find(actor,'encounters',encounterId).data
        if(encounter.patientId!==patientId||encounter.practitioner!==actor.username)
          fail('Consulta ajena o no vinculada al paciente')
      }
      if(typeof x.value!=='number'||!Number.isFinite(x.value)||Math.abs(x.value)>1e12)
        fail('Valor numérico inválido')
      const source=str(x.source,'Procedencia',32)
      if(!['clinician-measured','patient-provided','document-transcribed'].includes(source))
        fail('Procedencia clínica no permitida')
      const sourceAttachmentId=source==='document-transcribed'
        ?str(x.sourceAttachmentId,'Documento de origen',80):null
      if(sourceAttachmentId){
        const attachment=this.attachmentRow(actor,sourceAttachmentId)
        if(attachment.patient_id!==patientId)fail('El documento no corresponde al paciente')
      }
      const unit=str(x.unit,'Unidad',35),display=str(x.display,'Prueba o variable',160)
      const code=typeof x.code==='string'&&x.code.trim()?str(x.code,'Código',70):''
      const low=x.referenceLow===null||x.referenceLow===undefined?null:x.referenceLow
      const high=x.referenceHigh===null||x.referenceHigh===undefined?null:x.referenceHigh
      if(low!==null&&(typeof low!=='number'||!Number.isFinite(low)))
        fail('Límite inferior inválido')
      if(high!==null&&(typeof high!=='number'||!Number.isFinite(high)))
        fail('Límite superior inválido')
      if(typeof low==='number'&&typeof high==='number'&&low>high)
        fail('Intervalo de referencia inválido')
      return this.insert(actor,kind,{patientId,encounterId,display,code,value:x.value,unit,
        effectiveAt:date(x.effectiveAt),source,sourceAttachmentId,referenceLow:low,
        referenceHigh:high,status:'unverified',recordedBy:actor.username})
    }
    if(kind==='appointments') {
      const patientId=str(x.patientId,'Paciente',80),startsAt=date(x.startsAt),practitioner=str(x.practitioner,'Profesional',80)
      this.find(actor,'patients',patientId)
      const clash=this.list(actor,'appointments').some(a=>a.startsAt===startsAt&&a.practitioner===practitioner&&a.status==='scheduled')
      if(clash)fail('El profesional ya tiene una cita en ese horario')
      return this.insert(actor,kind,{ patientId,practitioner,startsAt,status:'scheduled',reason:str(x.reason,'Motivo',300) })
    }
    if(kind==='orders'||kind==='prescriptions'){
      if(actor.role!=='clinician')fail('Órdenes y recetas requieren profesional prescriptor')
      const encounterId=str(x.encounterId,'Consulta',80),enc=this.find(actor,'encounters',encounterId).data
      if(enc.status!=='signed'||enc.practitioner!==actor.username)fail('Debe firmar una consulta propia antes de emitir la orden')
      if(kind==='orders'){
        const modality=str(x.modality,'Tipo',20);if(!['laboratory','imaging'].includes(modality))fail('Tipo de orden no permitido')
        const service=x.service===undefined?(modality==='laboratory'?'laboratory':'imaging'):str(x.service,'Servicio',32)
        const services=modality==='laboratory'?['laboratory']:['imaging','xray','ultrasound','ct','mri','mammography','nuclear']
        if(!services.includes(service))fail('Servicio incompatible con modalidad')
        const priority=x.priority===undefined?'routine':str(x.priority,'Prioridad',20)
        if(!['routine','urgent','stat'].includes(priority))fail('Prioridad de orden inválida')
        return this.insert(actor,kind,{ encounterId,patientId:enc.patientId,modality,service,priority,
          description:text(x.description,'Estudio',600),
          clinicalQuestion:x.clinicalQuestion===undefined?'':text(x.clinicalQuestion,'Pregunta clínica',400),
          preparation:x.preparation===undefined?'':text(x.preparation,'Preparación',400),
          status:'ordered',result:'',reviewedBy:null })
      }
      const patient=this.find(actor,'patients',str(enc.patientId,'Paciente',80)).data
      const allergy=patient.allergyReview
      if(!allergy||typeof allergy!=='object'||Array.isArray(allergy))fail('Falta revisión de alergias del paciente')
      const reviewed=allergy as RecordData
      if(reviewed.reviewedBy!==actor.username||!['none-known','documented'].includes(String(reviewed.status)))
        fail('El prescriptor debe verificar y documentar alergias antes de recetar')
      if(x.safetyAcknowledged!==true)fail('Debe confirmar revisión de alergias, interacciones y dosis')
      // Legacy text prescriptions remain readable; new structured prescriptions
      // retain clinician-attested provenance and never imply a drug-database check.
      let regimen:RecordData|undefined
      if(x.regimen!==undefined){
        const r=obj(x.regimen)
        if(Object.keys(r).some(key=>!['presentation','dose','route','frequency','duration','quantity','instructions','reference'].includes(key)))
          fail('Campos de pauta no autorizados')
        regimen={presentation:str(r.presentation,'Presentación',160),dose:str(r.dose,'Dosis',100),
          route:str(r.route,'Vía',80),frequency:str(r.frequency,'Frecuencia',120),
          duration:str(r.duration,'Duración',100),quantity:str(r.quantity,'Cantidad',100),
          instructions:optionalNoteText(r.instructions,'Instrucciones',400),
          reference:str(r.reference,'Fuente farmacológica revisada',240)}
      }
      const directions=regimen?[
        'Presentación: '+regimen.presentation,'Dosis: '+regimen.dose,'Vía: '+regimen.route,
        'Frecuencia: '+regimen.frequency,'Duración: '+regimen.duration,'Cantidad: '+regimen.quantity,
        ...(regimen.instructions?['Indicaciones: '+regimen.instructions]:[]),
      ].join('\n'):text(x.directions,'Indicaciones',1400)
      return this.insert(actor,kind,{ encounterId,patientId:enc.patientId,medication:text(x.medication,'Medicamento',240),
        directions:text(directions,'Indicaciones',1400),...(regimen?{regimen}:{}),signedBy:actor.username,status:'prescribed',
        safetyReview:{ attestedBy:actor.username,at:new Date().toISOString(),allergyStatus:reviewed.status,
          allergyReviewAt:reviewed.reviewedAt,drugInteractionCatalogChecked:false } })
    }
    if(kind==='inventory')return this.insert(actor,kind,{ item:str(x.item,'Producto',200),units:0 })
    if(kind==='invoices') {
      const patientId=str(x.patientId,'Paciente',80);this.find(actor,'patients',patientId)
      const cents=Number(x.amountCents);if(!Number.isSafeInteger(cents)||cents<1)fail('Monto en centavos inválido')
      return this.insert(actor,kind,{ patientId,concept:str(x.concept,'Concepto',300),amountCents:cents,paidCents:0 })
    }
    // access() already rejects unrecognized kinds before this exhaustive dispatch.
    const patientId=str(x.patientId,'Paciente',80);this.find(actor,'patients',patientId)
    return this.insert(actor,'followups',{ patientId,assignedTo:str(x.assignedTo,'Responsable',80),dueAt:date(x.dueAt),
      description:text(x.description,'Tarea',500),status:'pending' })
  }



  /**
   * Store a patient-provided clinical file locally; never send it to chat or email.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param value - Untrusted patient attachment metadata and encoded file.
   * @returns Persisted attachment metadata without the raw payload.
   */
  addAttachment(actor:Actor,value:unknown):RecordData {
    if(actor.role!=='clinician'&&actor.role!=='psychologist')fail('Permiso clínico insuficiente para adjuntar')
    const x=obj(value),patientId=str(x.patientId,'Paciente',80)
    this.find(actor,'patients',patientId)
    const encounterId=typeof x.encounterId==='string'&&x.encounterId.trim()
      ? str(x.encounterId,'Consulta',80):null
    if(encounterId){
      const encounter=this.find(actor,'encounters',encounterId).data
      if(encounter.patientId!==patientId||encounter.practitioner!==actor.username)
        fail('Consulta no corresponde al paciente y profesional')
    }
    const name=str(x.name,'Nombre de archivo',180)
    const note=typeof x.note==='string'&&x.note.trim()?str(x.note,'Descripción',500):''
    const mime=str(x.mime,'Tipo de archivo',80)
    const encoded=str(x.base64,'Contenido',33_600_000)
    if(encoded.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded))
      fail('Archivo codificado inválido')
    const bytes=Buffer.from(encoded,'base64')
    const cap=mime==='model/gltf-binary'?24*1024*1024:5*1024*1024
    if(bytes.length===0||bytes.length>cap||bytes.toString('base64')!==encoded)
      fail('Archivo inválido o supera el límite de 24 MB GLB / 5 MB documentos')
    const png=bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    const jpeg=bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255
    const pdf=bytes.subarray(0,5).toString('ascii')==='%PDF-'
    const webp=bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'
    const anatomicalModel=mime==='model/gltf-binary'?inspectAnatomicalGlb(bytes):null
    if(x.anatomicalEvidence!==undefined&&!anatomicalModel)
      fail('La evidencia anatómica solo acompaña modelos GLB')
    const anatomicalEvidence=anatomicalModel?verifyAnatomicalEvidence(x.anatomicalEvidence,bytes):null
    if(anatomicalModel&&!/\.glb$/iu.test(name))fail('Archivo anatómico debe terminar en .glb')
    if(!((mime==='image/png'&&png)||(mime==='image/jpeg'&&jpeg)||
         (mime==='image/webp'&&webp)||(mime==='application/pdf'&&pdf)||anatomicalModel))
      fail('Solo archivos PDF e imágenes genuinos, o GLB anatómico autocontenido, están admitidos')
    const count=this.db.prepare('SELECT COUNT(*) AS total FROM health_attachments WHERE org=? AND patient_id=?')
      .get(actor.org,patientId) as {total:number}
    if(count.total>=100)fail('Límite de adjuntos del paciente alcanzado; contacte administración')
    const id=randomUUID(),now=new Date().toISOString()
    const sealed=this.seal(id,actor.org,'attachment',1,{
      patientId,encounterId,name,mime,base64:encoded,note,bytes:bytes.length,
      source:'patient-provided',reviewStatus:'pending',uploadedBy:actor.username,
      ...(anatomicalModel?{anatomicalModel}:{}),
      ...(anatomicalEvidence?{anatomicalEvidence}:{}),
    })
    this.db.exec('BEGIN IMMEDIATE')
    try{
      this.db.prepare('INSERT INTO health_attachments VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(id,actor.org,patientId,encounterId,1,sealed.iv,sealed.tag,sealed.payload,now,actor.username)
      this.audit(actor,'attachment.create',id)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    return {id,patientId,encounterId,name,mime,note,bytes:bytes.length,
      source:'patient-provided',reviewStatus:'pending',createdAt:now,uploadedBy:actor.username,
      ...(anatomicalModel?{anatomicalModel}:{}),
      ...(anatomicalEvidence?{anatomicalEvidence}:{})}
  }
  private attachmentRow(actor:Actor,id:string):AttachmentRow {
    if(actor.role!=='clinician'&&actor.role!=='psychologist')fail('Permiso clínico insuficiente para adjuntos')
    const row=this.db.prepare('SELECT * FROM health_attachments WHERE id=? AND org=?')
      .get(str(id,'Adjunto',80),actor.org) as AttachmentRow|undefined
    if(!row)fail('Adjunto inexistente o fuera de institución')
    this.find(actor,'patients',row.patient_id)
    if(row.encounter_id)this.find(actor,'encounters',row.encounter_id)
    return row
  }
  private openAttachment(row:AttachmentRow):RecordData {
    return this.open({...row,kind:'attachment',updated_at:row.created_at})
  }
  /**
   * Return metadata only, never the unencrypted binary payload.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param patientId - Patient identifier scoped to the actor's organization.
   * @returns Authorized attachment metadata, excluding binary content.
   */
  listAttachments(actor:Actor,patientId:string):readonly RecordData[]{
    if(actor.role!=='clinician'&&actor.role!=='psychologist')fail('Permiso clínico insuficiente')
    const id=str(patientId,'Paciente',80)
    this.find(actor,'patients',id)
    const rows=this.db.prepare(
      'SELECT * FROM health_attachments WHERE org=? AND patient_id=? ORDER BY created_at DESC LIMIT 100',
    ).all(actor.org,id) as AttachmentRow[]
    return rows.flatMap(row=>{
      if(row.encounter_id){
        const encounter=this.db.prepare("SELECT * FROM health_records WHERE id=? AND org=? AND kind='encounters'")
          .get(row.encounter_id,actor.org) as Row|undefined
        if(!encounter||!this.mayReadEncounter(actor,this.open(encounter)))return []
      }
      const {base64:_content,...details}=this.openAttachment(row)
      return [{...details,id:row.id,version:row.version,createdAt:row.created_at}]
    })
  }
  /**
   * Read attachment bytes only for an authenticated assigned clinician.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param id - Attachment identifier.
   * @returns Decrypted attachment bytes and validated MIME type.
   */
  readAttachment(actor:Actor,id:string):{mime:string;bytes:Buffer}{
    const row=this.attachmentRow(actor,id),attachment=this.openAttachment(row)
    const mime=str(attachment.mime,'Tipo de archivo',80)
    const encoded=str(attachment.base64,'Contenido',33_600_000)
    return {mime,bytes:Buffer.from(encoded,'base64')}
  }


  /**
   * Securely archive the clinician's evidence-bound interpretation draft.
   * A PDF, photo or GLB is NEVER itself an automated medical diagnosis.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param value - Untrusted clinician interpretation and source-linkage fields.
   * @returns Stored preliminary interpretation and its record revision.
   */
  createStudyInterpretation(actor:Actor,value:unknown):RecordData{
    if(actor.role!=='clinician')fail('Solo un médico asignado puede registrar interpretaciones')
    const x=obj(value),patientId=str(x.patientId,'Paciente',80)
    this.find(actor,'patients',patientId)
    const sourceAttachmentId=str(x.sourceAttachmentId,'Archivo original',80)
    const original=this.attachmentRow(actor,sourceAttachmentId)
    if(original.patient_id!==patientId)fail('El estudio no corresponde al paciente')
    const source=this.openAttachment(original)
    const evidence=evaluateStudyEvidence({
      modality:x.modality,sourceMime:source.mime,
      originalReviewed:x.originalReviewed,observations:x.observations,
      preliminaryInterpretation:x.preliminaryInterpretation,
      criticalConcern:x.criticalConcern,studyContext:x.studyContext,
      customModality:x.customModality,
    })
    // A suspected critical finding must not be silently archived as routine.
    if(evidence.criticalConcern==='suspected-critical'&&x.escalationAcknowledged!==true)
      fail('Debe reconocer que el hallazgo crítico requiere evaluación clínica inmediata')
    const id=randomUUID(),now=new Date().toISOString()
    const stored:RecordData={
      patientId,sourceAttachmentId,evidence,
      origin:'clinician-entered',aiDiagnosisPerformed:false,
      sourceReviewedByClinician:evidence.sourceReviewedByClinician,
      reviewStatus:'draft',recordedBy:actor.username,recordedAt:now,
    }
    const sealed=this.seal(id,actor.org,'study-interpretation',1,stored)
    this.db.exec('BEGIN IMMEDIATE')
    try{
      this.db.prepare('INSERT INTO health_study_interpretations VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(id,actor.org,patientId,sourceAttachmentId,1,sealed.iv,sealed.tag,
          sealed.payload,now,actor.username)
      this.audit(actor,'study.interpretation.draft',id)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    return {...stored,id,version:1}
  }

  /**
   * Only an assigned clinician may read linked assessments; no underlying image bytes.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param patientId - Patient identifier scoped to the actor's organization.
   * @returns Authorized study interpretation records without binary attachment bytes.
   */
  listStudyInterpretations(actor:Actor,patientId:string):readonly RecordData[]{
    if(actor.role!=='clinician')fail('Permiso médico requerido')
    const id=str(patientId,'Paciente',80)
    this.find(actor,'patients',id)
    const rows=this.db.prepare(
      'SELECT * FROM health_study_interpretations WHERE org=? AND patient_id=? ORDER BY created_at DESC LIMIT 100',
    ).all(actor.org,id) as Array<{
      id:string;org:string;patient_id:string;source_attachment_id:string;version:number;
      iv:string;tag:string;payload:string;created_at:string;authored_by:string
    }>
    return rows.map(row=>({
      ...this.open({id:row.id,org:row.org,kind:'study-interpretation',
        version:row.version,iv:row.iv,tag:row.tag,payload:row.payload,
        created_at:row.created_at,updated_at:row.created_at}),
      id:row.id,version:row.version,
    }))
  }

  /**
   * Physician attests reading the original, not that its medical claims are correct.
   * @param actor - Authenticated clinical actor; role and organization access are enforced.
   * @param id - Attachment identifier.
   * @param expectedVersion - Expected current record version for optimistic concurrency.
   * @returns Updated attachment metadata after recorded professional review.
   */
  reviewAttachment(actor:Actor,id:string,expectedVersion:number):RecordData {
    if(actor.role!=='clinician')fail('Solo el médico puede revisar documentos aportados')
    if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1)
      fail('Versión inválida')
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const row=this.attachmentRow(actor,id)
      if(row.version!==expectedVersion)fail('Conflicto de edición: recarga el documento')
      const current=this.openAttachment(row)
      if(current.reviewStatus!=='pending')fail('El documento ya fue revisado')
      const next:RecordData={...current,reviewStatus:'reviewed',reviewedBy:actor.username,
        reviewedAt:new Date().toISOString()}
      const version=row.version+1
      const sealed=this.seal(row.id,actor.org,'attachment',version,next)
      const changed=this.db.prepare(
        'UPDATE health_attachments SET version=?,iv=?,tag=?,payload=? WHERE id=? AND org=? AND version=?',
      ).run(version,sealed.iv,sealed.tag,sealed.payload,row.id,actor.org,expectedVersion)
      if(Number(changed.changes)!==1)fail('Conflicto de concurrencia')
      this.audit(actor,'attachment.reviewed',row.id)
      this.db.exec('COMMIT')
      const {base64:_content,...metadata}=next
      return {...metadata,id:row.id,version,createdAt:row.created_at}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }


  /**
   * Record a clinician's review of a research GLB against original imaging.
   * This never grants diagnostic or regulatory validation to the segmentation.
   * @param actor - Authenticated and patient-assigned physician.
   * @param id - Encrypted attachment identifier.
   * @param expectedVersion - Exact optimistic-concurrency version.
   * @param value - Review evidence and limitations attested by the physician.
   * @returns Encrypted clinical-record metadata, without GLB bytes.
   */
  reviewAnatomicalAttachment(actor:Actor,id:string,expectedVersion:number,value:unknown):RecordData {
    if(actor.role!=='clinician')fail('Solo el médico asignado puede revisar anatomía')
    if(!Number.isSafeInteger(expectedVersion)||expectedVersion<1)fail('Versión inválida')
    const review=obj(value)
    if(review.comparedWithSource!==true)fail('Debe comparar con las imágenes originales')
    const sourceReference=str(review.sourceReference,'Referencia de imágenes originales',160)
    const assessment=str(review.assessment,'Concordancia anatómica',32)
    if(!['consistent','uncertain','discordant'].includes(assessment))fail('Valoración anatómica inválida')
    const limitations=text(review.limitations,'Limitaciones del modelo',1200)
    this.db.exec('BEGIN IMMEDIATE')
    try{
      const row=this.attachmentRow(actor,id)
      if(row.version!==expectedVersion)fail('Conflicto de edición: recarga el modelo')
      const current=this.openAttachment(row)
      if(current.mime!=='model/gltf-binary')fail('Archivo no corresponde a un GLB anatómico')
      if(current.anatomicalReview)fail('La revisión ya está registrada; conserve su historial')
      const version=row.version+1
      const next:RecordData={...current,reviewStatus:'reviewed',
        anatomicalReview:{assessment,sourceReference,limitations,
          comparedWithSource:true,reviewedBy:actor.username,reviewedAt:new Date().toISOString(),
          clinicalValidation:'NOT_VALIDATED',researchOnly:true}}
      const sealed=this.seal(row.id,actor.org,'attachment',version,next)
      const changed=this.db.prepare(
        'UPDATE health_attachments SET version=?,iv=?,tag=?,payload=? WHERE id=? AND org=? AND version=?',
      ).run(version,sealed.iv,sealed.tag,sealed.payload,row.id,actor.org,expectedVersion)
      if(Number(changed.changes)!==1)fail('Conflicto de concurrencia')
      this.audit(actor,'anatomy.research-review',row.id)
      this.db.exec('COMMIT')
      const {base64:_content,...details}=next
      return {...details,id:row.id,version,createdAt:row.created_at}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }

  /** Atomic pharmacy dispense: only one signed prescription, matching available stock. */
  /**
   * Perform dispense within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param prescriptionId - Validated prescriptionId input for this clinical operation.
   * @param inventoryId - Validated inventoryId input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  dispense(actor:Actor,prescriptionId:string,inventoryId:string):{ prescription:RecordData;inventory:RecordData }{
    if(actor.role!=='pharmacy')fail('Solo personal farmacéutico autorizado puede dispensar')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const prescription=this.find(actor,'prescriptions',str(prescriptionId,'Receta',80))
      const inventory=this.find(actor,'inventory',str(inventoryId,'Existencia',80))
      if(prescription.data.status!=='prescribed')fail('La receta ya fue dispensada')
      if(prescription.data.medication!==inventory.data.item)fail('El producto no corresponde a la receta firmada')
      if(Number(inventory.data.units)<1)fail('Existencias insuficientes')
      const now=new Date().toISOString()
      const update=(kind:Kind,row:Row,data:RecordData)=>{
        const nextVersion=row.version+1,sealed=this.seal(row.id,actor.org,kind,nextVersion,data)
        const result=this.db.prepare('UPDATE health_records SET version=?,iv=?,tag=?,payload=?,updated_at=? WHERE id=? AND org=? AND kind=? AND version=?')
          .run(nextVersion,sealed.iv,sealed.tag,sealed.payload,now,row.id,actor.org,kind,row.version)
        if(Number(result.changes)!==1)fail('Conflicto de concurrencia de dispensación')
        return { ...data,id:row.id,version:nextVersion,createdAt:row.created_at,updatedAt:now }
      }
      const changedRx=update('prescriptions',prescription.row,{ ...prescription.data,status:'dispensed',dispensedBy:actor.username,dispensedAt:now })
      const changedStock=update('inventory',inventory.row,{ ...inventory.data,units:Number(inventory.data.units)-1 })
      this.audit(actor,'prescription.dispense',prescription.row.id)
      this.db.exec('COMMIT');return { prescription:changedRx,inventory:changedStock }
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }

  /** Reserve exactly one verified, clinician-authorized reminder. Never expose clinical details. */
  /**
   * Perform beginReminder within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param appointmentId - Validated appointmentId input for this clinical operation.
   * @param sender - Validated sender input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  beginReminder(actor:Actor,appointmentId:string,sender:string):{ recipient:string;subject:string;body:string;appointmentId:string }{
    if(actor.role!=='clinician')fail('El recordatorio requiere confirmación de profesional clínico')
    const appointment=this.find(actor,'appointments',str(appointmentId,'Cita',80)).data
    if(appointment.practitioner!==actor.username||appointment.status!=='scheduled')
      fail('Esta cita no corresponde al profesional o ya no está programada')
    const patient=this.find(actor,'patients',str(appointment.patientId,'Paciente',80)).data
    const proof=patient.contactEvidence
    if(!proof||typeof proof!=='object'||Array.isArray(proof))
      fail('Falta registro verificable de consentimiento')
    const evidence=proof as RecordData
    if(evidence.consent!=='granted'||evidence.verified!==true||evidence.recipient!==patient.email||
      typeof evidence.recordedBy!=='string'||typeof evidence.evidenceRef!=='string')
      fail('Correo no verificado o consentimiento no registrado de forma auditable')
    const recipient=str(patient.email,'Correo electrónico',254)
    if(!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/u.test(recipient))fail('Correo electrónico inválido')
    const now=new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO health_reminders VALUES (?,?,?,?,?,?)').run(appointmentId,actor.org,'pending',sender,null,now)
      this.audit(actor,'reminder.queued',appointmentId)
      this.db.exec('COMMIT')
    }catch(_error){this.db.exec('ROLLBACK');throw new Error('Este recordatorio ya fue reservado; no se reenviará automáticamente')}
    return { recipient,appointmentId,subject:'Recordatorio de cita',body:
      'Este es un recordatorio de su cita programada. Para cualquier cambio, contacte directamente al consultorio. No responda con información clínica por correo.\n\nPHOENIX Health' }
  }
  /**
   * Reauthorize immediately before the Gmail send request. This is a second
   * check, not an alternative to the consent and access checks at reservation.
   * @param actor - The still-authenticated prescribing clinician.
   * @param appointmentId - The already-reserved appointment.
   * @param sender - The verified configured institutional mailbox.
   * @param recipient - The original verified recipient for this delivery.
   */
  confirmReminderDelivery(actor:Actor,appointmentId:string,sender:string,recipient:string):void {
    if(actor.role!=='clinician')fail('El recordatorio requiere profesional clínico')
    const pending=this.db.prepare(
      'SELECT sender,status FROM health_reminders WHERE appointment_id=? AND org=?',
    ).get(appointmentId,actor.org) as { sender:string;status:string }|undefined
    if(!pending||pending.status!=='pending'||pending.sender!==sender)
      fail('Recordatorio no autorizado o no pendiente')
    const appointment=this.find(actor,'appointments',str(appointmentId,'Cita',80)).data
    if(appointment.practitioner!==actor.username||appointment.status!=='scheduled')
      fail('La cita fue cancelada, completada o reasignada')
    const patient=this.find(actor,'patients',str(appointment.patientId,'Paciente',80)).data
    const proof=patient.contactEvidence
    if(!proof||typeof proof!=='object'||Array.isArray(proof))
      fail('Consentimiento de comunicaciones revocado o ausente')
    const evidence=proof as RecordData
    if(evidence.consent!=='granted'||evidence.verified!==true||
       typeof evidence.recordedBy!=='string'||typeof evidence.evidenceRef!=='string'||
       typeof patient.email!=='string'||evidence.recipient!==patient.email||
       patient.email!==recipient||patient.emailConsent!==true||patient.emailVerified!==true)
      fail('Consentimiento o correo modificado: no se enviará el recordatorio')
  }
  /** Record Gmail provider confirmation, or uncertainty without an automatic duplicate retry. */
  /**
   * Perform finishReminder within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param appointmentId - Validated appointmentId input for this clinical operation.
   * @param providerId - Confirmed Gmail message ID, or undefined when delivery failed.
   * @param cancelledBeforeSend - Whether no request was submitted to Gmail.
   */
  finishReminder(actor:Actor,appointmentId:string,providerId:string|undefined,cancelledBeforeSend=false):void {
    if(actor.role!=='clinician')fail('Personal no autorizado')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result=this.db.prepare("UPDATE health_reminders SET status=?,provider_id=? WHERE appointment_id=? AND org=? AND status='pending'")
        .run(providerId?'sent':cancelledBeforeSend?'cancelled':'uncertain',
          providerId??null,appointmentId,actor.org)
      if(Number(result.changes)!==1)fail('Recordatorio desconocido o ya completado')
      this.audit(actor,providerId?'reminder.sent':cancelledBeforeSend?'reminder.cancelled':'reminder.uncertain',appointmentId)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  /** Disclose delivery states to admin only, never recipient addresses. */
  /**
   * Perform reminders within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  reminders(actor:Actor):readonly RecordData[] {
    if(actor.role!=='admin')fail('Acceso administrativo requerido')
    return this.db.prepare('SELECT appointment_id AS appointmentId,status,sender,started FROM health_reminders WHERE org=? ORDER BY started DESC LIMIT 300').all(actor.org)
  }

  /**
   * Perform update within the isolated clinical workflow.
   * @param actor - Validated actor input for this clinical operation.
   * @param kind - Validated kind input for this clinical operation.
   * @param id - Validated id input for this clinical operation.
   * @param version - Validated version input for this clinical operation.
   * @param value - Validated value input for this clinical operation.
   * @returns The operation result, restricted to this authorized clinical context.
   */
  update(actor:Actor,kind:Kind,id:string,version:number,value:unknown):RecordData {
    if(kind==='orders') this.access(actor,kind)
    else this.access(actor,kind,true)
    if(!Number.isSafeInteger(version)||version<1)fail('Versión inválida')
    const x=withLimit(value)
    if(kind==='patients'){
      if(x.action==='history'){
        // Longitudinal chart remains an authenticated, encrypted patient document.
        if(actor.role!=='clinician')fail('Historia longitudinal requiere profesional médico')
        // Permission and optimistic version checks precede inspection of clinical fields.
        const target=this.find(actor,'patients',id)
        if(target.row.version!==version)fail('Conflicto de edición: recarga el registro')
        const details=obj(x.record)
        const fields=['pastMedical','pastSurgical','familyHistory','currentMedications','vaccinations','habits','problems',
          'hospitalizations','transfusions','trauma','tobacco','alcohol','sleep','nutrition',
          'physicalActivity','occupation','exposures','housing','gynecologicObstetric',
          'pediatricDevelopment','geriatricFunction','mentalHealthHistory','reviewOfSystems'] as const
        if(Object.keys(details).some(key=>!fields.includes(key as typeof fields[number])))
          fail('Campo de historia longitudinal no autorizado')
        const medicalHistory:RecordData={}
        for(const field of fields){
          const oldHistory=target.data.medicalHistory as RecordData|undefined
          const value=details[field]??oldHistory?.[field]??''
          if(typeof value!=='string'||value.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
            fail('Dato de historia longitudinal inválido')
          // An empty value means 'unrecorded', never a negative clinical finding.
          medicalHistory[field]=value.trim()
        }
        return this.modify(actor,kind,id,version,current=>({
          ...current,medicalHistory,
          medicalHistoryReview:{ reviewedBy:actor.username,reviewedAt:new Date().toISOString(),source:'clinician-entered' },
        }))
      }
      if(x.action==='identity-context'){
        // The patient's reported identity details are separate from diagnoses
        // and can be amended with an audited, optimistic-version transaction.
        const target=this.find(actor,'patients',id)
        if(target.row.version!==version)fail('Conflicto de edición: recarga el registro')
        const sexAtBirth=biologicalSex(x.sexAtBirth)
        const genderIdentity=x.genderIdentity===undefined||x.genderIdentity===null?''
          :typeof x.genderIdentity==='string'?x.genderIdentity.trim():fail('Identidad referida inválida')
        if(genderIdentity.length>160)fail('Identidad referida excesiva')
        return this.modify(actor,kind,id,version,current=>({
          ...current,sexAtBirth:sexAtBirth??null,genderIdentity,
        }))
      }
      if(x.action==='allergy-review'){
        if(actor.role!=='clinician')fail('Solo el médico responsable puede verificar alergias')
        return this.modify(actor,kind,id,version,(current)=>{
          const status=str(x.status,'Estado de alergias',24)
          if(!['none-known','documented'].includes(status))fail('Estado de alergias no confirmado')
          const details=typeof x.details==='string'?x.details.trim():''
          if(status==='documented'&&(!details||details.length>2500))fail('Documente los alérgenos y reacciones')
          return { ...current,allergyReview:{ status,details:status==='documented'?details:'',
            reviewedBy:actor.username,reviewedAt:new Date().toISOString() } }
        })
      }
      if(x.action!=='contact')fail('Acción de contacto inválida')
      return this.modify(actor,kind,id,version,(current)=>{
        if(!['reception','clinician','admin'].includes(actor.role))fail('Acceso denegado')
        const method=str(x.method,'Método',30)
        if(!['in-person','signed-document','verified-call'].includes(method))fail('Método de verificación inválido')
        const evidenceRef=str(x.evidenceRef,'Referencia de evidencia',160)
        if(!/^[A-Za-z0-9._:/ -]{4,160}$/u.test(evidenceRef))fail('Referencia documental inválida')
        if(x.consent!=='granted'&&x.consent!=='revoked')fail('Consentimiento inválido')
        const consent=x.consent==='granted',verified=consent&&x.emailVerified===true
        const recipient=typeof current.email==='string'?current.email:''
        if(consent&&(!verified||!recipient))fail('Debe verificarse el correo antes de autorizar comunicaciones')
        const contactEvidence={ consent:x.consent,method,evidenceRef,recipient,
          verified,recordedBy:actor.username,recordedAt:new Date().toISOString() }
        return { ...current,emailConsent:consent,emailVerified:verified,contactEvidence }
      })
    }

    if(kind==='observations'){
      if(actor.role!=='clinician'||x.action!=='verify')fail('Verificación clínica no autorizada')
      return this.modify(actor,kind,id,version,current=>{
        if(current.status!=='unverified')fail('La observación ya fue verificada')
        return {...current,status:'verified',verifiedBy:actor.username,
          verifiedAt:new Date().toISOString()}
      })
    }
    if(kind==='encounters'){
      const data=this.find(actor,kind,id).data
      if(data.practitioner!==actor.username)fail('Consulta de otro profesional')
      const action=str(x.action,'Acción',30)
      if(action==='answer')return this.modify(actor,kind,id,version,(current)=>{
        if(current.status==='signed')fail('No se pueden alterar respuestas de una consulta firmada')
        const field=str(x.field,'Pregunta',40),answer=text(x.answer,'Respuesta',1600)
        const answered=current.interviewAnswers
        const previous=answered&&typeof answered==='object'&&!Array.isArray(answered)
          ? answered as RecordData:{}
        if(Object.hasOwn(previous,field))fail('La respuesta ya fue registrada; requiere corrección clínica formal')
        const mode=current.mode==='manual'?'professional':current.mode==='kira'?'kira':'mixed'
        const next=localInterviewPlan(String(current.complaint).slice(0,500),
          String(current.specialty).slice(0,100),mode,Object.keys(previous))
        if(!next.nextQuestions.some(question=>question.key===field))
          fail('Pregunta fuera del interrogatorio propuesto')
        return { ...current,interviewAnswers:{ ...previous,[field]:answer },status:'draft',reviewedVersion:null }
      })
      if(action==='draft-from-interview')return this.modify(actor,kind,id,version,(current)=>{
        if(current.status==='signed')fail('La historia firmada no admite un nuevo borrador')
        if(typeof current.history==='string'&&current.history.trim())
          fail('La historia contiene texto; revísela manualmente para no sobrescribir información')
        const recorded=obj(current.interviewAnswers)
        const answers=Object.entries(recorded)
        if(answers.length===0)fail('Registre primero al menos una respuesta de entrevista')
        const lines=answers.map(([field,value])=>{
          if(!/^[a-z_]{1,40}$/u.test(field)||typeof value!=='string'||!value.trim())
            fail('Entrevista inválida; se requiere revisión profesional')
          return `- ${field}: ${value}`
        })
        const history=[
          `Motivo registrado: ${String(current.complaint)}`,
          'Respuestas documentadas por el profesional (sin inferir negativos):',
          ...lines,
          'Borrador sin validación: completar antecedentes, exploración y valoración clínica.',
        ].join('\n')
        return { ...current,history,exam:'',assessment:'',plan:'',status:'draft',
          reviewedVersion:null,draftSource:'professional-recorded-interview' }
      })
      if(action==='document')return this.modify(actor,kind,id,version,(current)=>{
        if(current.status==='signed')fail('Historia firmada: requiere adenda independiente')
        return { ...current,history:text(x.history,'Historia',16000),
          exam:optionalNoteText(x.exam,'Exploración',8000),
          assessment:optionalNoteText(x.assessment,'Valoración',8000),
          plan:optionalNoteText(x.plan,'Plan',8000),
          status:'draft',reviewedVersion:null }
      })
      if(action==='review')return this.modify(actor,kind,id,version,(current)=>{
        if(current.status!=='draft'||!current.history)fail('Se requiere historia en borrador')
        return { ...current,status:'reviewed',reviewedVersion:version+1 }
      })
      if(action==='sign')return this.modify(actor,kind,id,version,(current)=>{
        if(current.status!=='reviewed'||current.reviewedVersion!==version)fail('La versión revisada debe coincidir para firmar')
        return { ...current,status:'signed',signedBy:actor.username,signedAt:new Date().toISOString() }
      })
      fail('Acción clínica no permitida')
    }
    if(kind==='orders')return this.modify(actor,kind,id,version,(current)=>{
      const action=str(x.action,'Acción',40)
      if(action==='result'){
        if(current.status!=='ordered'||!(current.modality==='laboratory'&&actor.role==='lab'||current.modality==='imaging'&&actor.role==='radiology'))
          fail('Solo personal autorizado puede registrar el resultado')
        // The performing department flags criticality; no automated threshold is assumed.
        const critical=x.critical===true
        return { ...current,result:text(x.result,'Resultado',5000),
          status:critical?'critical-pending-review':'resulted',critical,
          reportedBy:actor.username,reportedAt:new Date().toISOString(),
          criticalEscalationRequired:critical }
      }
      if(action==='review'&&actor.role==='clinician'&&
        (current.status==='resulted'||current.status==='critical-pending-review')){
        const linked=this.find(actor,'encounters',str(current.encounterId,'Consulta de la orden',80)).data
        if(linked.practitioner!==actor.username)
          fail('Solo el médico responsable de esta consulta puede revisar el resultado')
        if(current.status==='critical-pending-review'&&x.criticalAcknowledged!==true)
          fail('El resultado crítico exige confirmación explícita y gestión asistencial inmediata')
        return { ...current,status:'reviewed',reviewedBy:actor.username,
          reviewedAt:new Date().toISOString(),criticalAcknowledged:current.critical===true }
      }
      fail('Transición de orden no permitida')
    })
    if(kind==='inventory')return this.modify(actor,kind,id,version,(current)=>{
      if(actor.role!=='pharmacy'&&actor.role!=='admin')fail('Acceso a farmacia requerido')
      const delta=Number(x.delta);if(!Number.isSafeInteger(delta)||delta===0||Math.abs(delta)>100000)fail('Movimiento inválido')
      const total=Number(current.units)+delta;if(total<0)fail('Inventario insuficiente')
      return { ...current,units:total }
    })
    if(kind==='invoices')return this.modify(actor,kind,id,version,(current)=>{
      const payment=Number(x.paymentCents)
      if(!Number.isSafeInteger(payment)||payment<=0||Number(current.paidCents)+payment>Number(current.amountCents))fail('Pago fuera de saldo')
      return { ...current,paidCents:Number(current.paidCents)+payment }
    })
    if(kind==='appointments'||kind==='followups')return this.modify(actor,kind,id,version,(current)=>{
      const status=str(x.status,'Estado',24)
      if(kind==='appointments'&&!['scheduled','completed','cancelled'].includes(status))fail('Estado inválido')
      if(kind==='followups'&&!['pending','done','cancelled'].includes(status))fail('Estado inválido')
      if(kind==='followups'&&current.origin==='critical-result'){
        if(current.status!=='pending'||status!=='done')fail('Seguimiento crítico solo admite cierre documentado')
        if(actor.role!=='clinician'||current.assignedTo!==actor.username)
          fail('Solo el médico responsable puede cerrar un seguimiento crítico')
        const sourceId=str(current.sourceOrderId,'Orden crítica',80)
        const source=this.find(actor,'orders',sourceId).data
        if(source.status!=='reviewed'||source.reviewedBy!==actor.username||
            source.critical!==true||source.patientId!==current.patientId)
          fail('El médico debe revisar el resultado crítico antes de completar el seguimiento')
        return { ...current,status,completedBy:actor.username,completedAt:new Date().toISOString() }
      }
      return { ...current,status }
    })
    fail('Actualización no habilitada')
  }
}
/** The module names exposed to the validated clinical route layer. */
export const healthKinds=[...TYPES]
