/** Quality gate for new, reviewable local initiative proposals. */
import type { ObjectJsonSchema } from '@phoenix-ai/dsh-tools'
import type { SessionEvent } from '@phoenix-ai/dsh-session'
import { INITIATIVE_EVIDENCE_LABELS as evidenceLabels } from './initiative-experiment.ts'

/** Sentinel indicating that an initiative cycle produced no new material finding.
 */
export const NO_MATERIAL_UPDATE = 'NO_MATERIAL_UPDATE'

/** Strict structured result schema for one reviewable proposal or no material development.
 */
export const INITIATIVE_OUTPUT_SCHEMA: ObjectJsonSchema = {
  type:'object',additionalProperties:false,
  properties:{
    kind:{ type:'string',enum:['none','proposal'] },title:{ type:'string',description:'5–100 characters.' },
    problem:{ type:'string',description:'15–320 characters.' },idea:{ type:'string',description:'25–700 characters.' },
    next:{ type:'string',description:'15–450 characters; one specific reversible test.' },basis:{ type:'string',enum:['hypothesis','observed'] },evidenceTool:{ type:'string',enum:Object.keys(evidenceLabels) },
  },
  required:['kind'],
}

/** Opt-in schema. The legacy read-only initiative never receives this field. */
export const INITIATIVE_DRAFT_OUTPUT_SCHEMA: ObjectJsonSchema = {
  ...INITIATIVE_OUTPUT_SCHEMA,
  properties:{ ...INITIATIVE_OUTPUT_SCHEMA.properties,draft:{
    type:'object',additionalProperties:false,properties:{
      kind:{ type:'string',enum:['document','numeric-tool','table-tool'] },
      body:{ type:'string',description:'Actual useful inert plain-text document, only for document kind.' },
    },required:['kind'],
  } },
}

/** Produce a material new inert artifact only within the owner-approved draft mode. */
export const INITIATIVE_DRAFT_OUTPUT_GUIDE = [
  'Draft mode is optional: finish the one useful proposal first, then include an inert draft if it fits this cycle.',
  'A document draft is a complete original plain-text checklist, brief, or prototype specification in draft.body, not raw private data.',
  'For a numeric or table-tool draft, perform one successful current-cycle phoenix_amplifier recipe-test or table-recipe-test bound to the exact definition and 3-8 distinct synthetic fixtures; otherwise omit the draft and propose that reversible test next.',
  'Preserve the artifact for owner review only. No executable installation, path, credential, publication, external action, permission change, or claim of promotion.',
].join(' ')
/** Bounded original initiative guidance distinguishing observed receipts from hypotheses.
 */
export const INITIATIVE_OUTPUT_GUIDE = [
  'Return exactly one material new idea or kind=none when there is no useful new development.',
  'This is a short bounded cycle, not a full project. Use the existing aggregate observation; make at most one call per useful evidence question and do not repeat the same aggregate query without new evidence. Once there is a useful grounded hypothesis or sufficient evidence, promptly call structured_output with one proposal. Defer further research or prototype work to its next reversible experiment rather than spending the whole cycle on tool calls.',
  'For a proposal give concise title (5–100 chars), concrete problem (15–320), original idea (25–700), specific reversible next experiment (15–450), and basis.',
  'basis=hypothesis for conceptual work, basis=observed only for an actual successful authorized native read or pure verification in this cycle.',
  'Name the actual evidenceTool if observed. Never pretend a proposed tool, prototype, or product was implemented or tested.',
  'Do not repeat prior ideas, invent market evidence, promise sales, request secrets, touch production, or schedule work outside the approved goal.',
].join(' ')

function clean(raw: unknown, min: number, max: number, field: string): string {
  if(typeof raw!=='string'||raw.length>max||/[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/u.test(raw))throw Error('invalid initiative field: ' + field)
  const value=raw.replace(/\s+/gu,' ').trim()
  if(value.length<min)throw Error('non-actionable initiative field: ' + field)
  return value
}
function normal(text:string):string{return text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()}
function repeated(title:string,idea:string,prior:readonly string[]):boolean{
  const key=normal(title)
  const current=new Set(normal(idea).split(' ').filter(w=>w.length>3))
  return prior.some((row)=>{
    const lines=row.split('\n')
    const old=lines[0]?.replace(/^Propuesta (?:por evaluar|con observación local):\s*/u,'')??''
    if(normal(old)===key)return true
    const oldIdea=lines.find(line=>line.startsWith('Idea: '))
    if(oldIdea===undefined||current.size<4)return false
    const other=new Set(normal(oldIdea.slice(6)).split(' ').filter(w=>w.length>3))
    const overlap=[...current].filter(word=>other.has(word)).length
    return overlap/Math.max(current.size,other.size)>=0.88
  })
}

/** Extract actual current-child successful tool receipts, never accept a model's assertion of a call.
 * @param events - Actual session events from the initiative child.
 * @returns Distinct successful, recognized tool names from the current turn.
 */
export function observedInitiativeTools(events: readonly SessionEvent[]): readonly string[] {
  const start=events.findLastIndex(event=>event.type==='turn/start')
  if(start<0)return []
  const pending=new Map<string,string>(),verified=new Set<string>()
  for(const event of events.slice(start)){
    if(event.type==='tool/call'&&Object.hasOwn(evidenceLabels,event.data.name))pending.set(event.data.callId,event.data.name)
    if(event.type!=='tool/result')continue
    const name=pending.get(event.data.message.source.callId)
    if(name===undefined)continue
    pending.delete(event.data.message.source.callId)
    const block=event.data.message.content[0]
    if(event.data.error||block.isError)continue
    const valid=block.content.some((item)=>{
      if(item.type!=='text'||!item.text.trim())return false
      try{
        const parsed:unknown=JSON.parse(item.text)
        if(parsed===null||typeof parsed!=='object'||Array.isArray(parsed))return false
        const status=(parsed as { status?:unknown }).status
        return !['failed','denied','unavailable','unknown-outcome','error'].includes(String(status))
      }catch{return false}
    })
    if(valid)verified.add(name)
  }
  return [...verified]
}

/** Publish only new concrete proposals; a tool receipt is not independent validation of the idea.
 * @param structured - Untrusted structured proposal result.
 * @param history - Previously delivered proposal summaries for deduplication.
 * @param observed - Verified current-cycle successful tool names.
 * @returns A validated material public summary or the no-update sentinel.
 */
export function initiativeSummary(structured: unknown, history: readonly string[], observed: readonly string[]): string {
  if(!structured||typeof structured!=='object'||Array.isArray(structured))throw Error('invalid initiative result')
  const raw=structured as Record<string,unknown>
  if(raw.kind==='none')return NO_MATERIAL_UPDATE
  if(raw.kind!=='proposal')throw Error('invalid initiative result kind')
  const title=clean(raw.title,5,100,'title'),problem=clean(raw.problem,15,320,'problem'),idea=clean(raw.idea,25,700,'idea'),next=clean(raw.next,15,450,'next')
  if(raw.basis!=='hypothesis'&&raw.basis!=='observed')throw Error('invalid initiative basis')
  const evidence=typeof raw.evidenceTool==='string'&&Object.hasOwn(evidenceLabels,raw.evidenceTool)
    &&observed.includes(raw.evidenceTool)?evidenceLabels[raw.evidenceTool]:undefined
  if(raw.basis==='observed'&&evidence===undefined)return NO_MATERIAL_UPDATE
  if(repeated(title,idea,history))return NO_MATERIAL_UPDATE
  return [
    (raw.basis==='observed'?'Propuesta con observación local: ':'Propuesta por evaluar: ')+title,
    'Problema: '+problem,'Idea: '+idea,'Próxima prueba: '+next,
    ...(raw.basis==='observed'&&evidence!==undefined?['Evidencia de ejecución: '+evidence+'. La propuesta aún requiere comprobación.']:[]),
  ].join('\n')
}

export { prepareInitiativeDraft, validateInitiativeDraft } from './initiative-draft.ts'
