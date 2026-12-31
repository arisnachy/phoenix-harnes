/** Native exact-file watch tools and explicit owner consent. */
import type { Context } from '@phoenix-ai/cordis'
import { defineTool,type PreToolDecision,type ToolDefinition } from '@phoenix-ai/dsh-tools'
import { isAbsolute } from 'node:path'
import { mailRecord } from './assistant-mail-store.ts'
import { armLocalFileWatch,type LocalFileEventType,type LocalFileWakeLedger } from './local-file-wake-feed.ts'
import { authorizeLocalFileScope,normalizeLocalFileRelativePath,sampleLocalFile } from './local-file-wake-scope.ts'
import type { WakeEngine } from './wake-engine.ts'

const CREATE='phoenix_local_file_watch_create'
const TYPES=['file.created','file.modified','file.deleted'] as const
const ALLOWED=new Set(['relative_path','event_type','once','title'])
function parse(raw:unknown){
  const args=mailRecord(raw)
  if(Object.keys(args).some(key=>!ALLOWED.has(key))||typeof args.relative_path!=='string'
    ||!TYPES.includes(args.event_type as LocalFileEventType)||(args.once!==undefined&&typeof args.once!=='boolean'))
    throw Error('Specify an exact local file and a supported event type.')
  const title=args.title
  if(title!==undefined&&(typeof title!=='string'||!title.trim()||title.length>120||/[\p{Cc}\p{Cf}]/u.test(title)))throw Error('Invalid watch title')
  return { relativePath:normalizeLocalFileRelativePath(args.relative_path),eventType:args.event_type as LocalFileEventType,
    once:args.once===true,title:typeof title==='string'?title.trim():'Aviso local de archivo' }
}
function workspace(agent: { id:string;session:{ header:{ cwd?:string } } }|undefined):string{
  const root=agent?.session.header.cwd
  if(!agent?.id||typeof root!=='string'||!isAbsolute(root))throw Error('An owner conversation with an approved workspace is required.')
  return root
}
/** Require a distinct, explicit owner review at the standard tool gate.
 * @param ctx - Tool registry context.
 * @returns Disposer.
 */
export function installLocalFileWatchApproval(ctx:Context):()=>void{
  return ctx.on('tools/pre-execute',async (exec,next):Promise<PreToolDecision>=>{
    if(exec.name!==CREATE)return next()
    const prior=await next();if(prior.kind==='deny')return prior
    try{
      const rule=parse(exec.arguments),root=workspace(exec.agent)
      const reason=['Autorizar vigilancia local de un archivo:','Carpeta de trabajo: '+root,
        'Archivo exacto: '+rule.relativePath,'Evento: '+rule.eventType,
        rule.once?'Una coincidencia futura.':'Coincidencias futuras hasta que la pauses o canceles.',
        'Solo metadatos; no leer contenido, modificar archivos ni enviar información fuera de este chat.'].join('\n')
      return { kind:'ask',reason:prior.kind==='ask'&&prior.reason?prior.reason+'\n\n'+reason:reason,risk:'high',reversible:true }
    }catch{return { kind:'deny',reason:'Se necesita un archivo relativo exacto y una conversación con una carpeta aprobada.' }}
  })
}
/** Create the owner-bound, future-only local notice tools.
 * @param engine - Persistent wake rules.
 * @param ledger - Native local metadata ledger.
 * @returns Tool definitions.
 */
export function createLocalFileWakeTools(engine:WakeEngine,ledger:LocalFileWakeLedger):readonly ToolDefinition[]{
  return [defineTool({
    name:CREATE,
    description:'With explicit owner approval, monitor one exact relative regular file in the current selected local workspace. '
      +'Notify this conversation when it is created, modified or deleted. Only future metadata changes, no content, no writes, no directory scans. '
      +'Ask for the exact relative path if unknown. Do not use for remote/cloud paths, globs or directories.',
    parameters:{
      relative_path:{ type:'string',required:true,description:'Exact path relative to the selected workspace; existing parent directories only.' },
      event_type:{ type:'string',enum:['file.created','file.modified','file.deleted'],required:true },
      once:{ type:'boolean',description:'Stop after the first notice; otherwise continue until cancellation.' },
      title:{ type:'string' },
    },
    output:{ schema:{ type:'object',additionalProperties:true },render:(_args,value)=>[{ type:'text',text:JSON.stringify(value) }] },
    async execute(raw,exec){
      const root=workspace(exec.agent),input=parse(raw),owner=exec.agent?.id
      if(owner===undefined)throw Error('A file watch needs an owner conversation')
      const scope=await authorizeLocalFileScope(root,input.relativePath),baseline=await sampleLocalFile(scope)
      const rule=await armLocalFileWatch(engine,ledger,scope,baseline,owner,input.eventType,input.once,input.title)
      return { id:rule.id,status:rule.status,relative_path:scope.relativePath,event_type:rule.eventType,
        baseline:'future-only',metadata_only:true,mode:'notification',once:rule.once }
    },
  }),defineTool({
    name:'phoenix_local_file_watch_status',
    description:'Inspect only the exact file notices owned by this conversation. No file content is read.',
    parameters:{},
    output:{ schema:{ type:'array',items:{ type:'object',additionalProperties:true } },render:(_args,value)=>[{ type:'text',text:JSON.stringify(value) }] },
    async execute(_args,exec){
      const owner=exec.agent?.id
      if(!owner)return []
      const rows=await ledger.list()
      return (await engine.list()).filter(rule=>rule.localFileBinding!==undefined&&rule.targetAgentId===owner).map((rule)=>{
        const row=rows.find(item=>item.triggerId===rule.id&&item.binding===rule.localFileBinding)
        return { id:rule.id,title:rule.title,status:rule.status,event_type:rule.eventType,fire_count:rule.fireCount,
          feed:row?.issue??(row===undefined?'baseline-unavailable':row.needsBaseline?'rebaseline-pending':'ready'),
          ...(row===undefined?{}:{ relative_path:row.scope.relativePath,baseline:row.baseline.state,pending:row.pending!==undefined }) }
      })
    },
  })]
}
