/** One owner-approved standing local initiative with durable steering. */
import type { Context } from '@phoenix-ai/cordis'
import { defineTool, ToolArgsError, type PreToolDecision, type ToolDefinition } from '@phoenix-ai/dsh-tools'
import type { ProactivityEngine } from './proactivity-engine.ts'

const NAME = 'phoenix_finix_autonomy'

function parameters(value: unknown): { goal: string; everyMinutes: number; drafts: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ToolArgsError(['Invalid Finix initiative'])
  const raw = value as { goal?: unknown; everyMinutes?: unknown; drafts?:unknown }
  const goal = typeof raw.goal === 'string' ? raw.goal.trim() : ''
  const everyMinutes = raw.everyMinutes ?? 10
  if (!goal || goal.length > 1500 || typeof everyMinutes !== 'number' || !Number.isSafeInteger(everyMinutes)
    || everyMinutes < 5 || everyMinutes > 60 || (raw.drafts!==undefined&&typeof raw.drafts!=='boolean')) throw new ToolArgsError(['Give a bounded goal and cadence between 5 and 60 minutes'])
  return { goal, everyMinutes, drafts:raw.drafts===true }
}

/** Standing work and its exact goal/destination need a visible human review.
 * @param ctx - Host tool registry context.
 * @returns Disposer for the exact persistent-initiative approval hook.
 */
export function installFinixAutonomyApproval(ctx: Context): () => void {
  return ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (exec.name !== NAME) return next()
    const prior = await next()
    if (prior.kind === 'deny') return prior
    const raw:unknown=exec.arguments
    if(raw===null||typeof raw!=='object'||Array.isArray(raw)||(raw as { operation?:unknown }).operation!=='start')return prior
    if (!exec.agent?.id) return { kind:'deny', reason:'An authorized owner conversation is required' }
    try {
      const { goal, everyMinutes, drafts } = parameters(raw)
      const reason = [
        'Autorizar una misión propia de Finix, persistente hasta pausarla o cancelarla.',
        'Objetivo: ' + goal, 'Ciclos locales cada ' + String(everyMinutes) + ' minutos, subordinados a tu actividad y al estado de los recursos.',
        'Sólo datos agregados, herramientas de lectura autorizadas y pruebas puras; sin correos, cambios externos, GPU ajena ni publicación.',
        drafts?'Permitir además borradores privados e inertes de documentos y recetas numéricas verificadas; máximo 16, sin ejecución, permisos ni instalación automática.':'Sólo propuestas de lectura y pruebas puras, sin borradores.',
        'Las propuestas nuevas se guardan para esta conversación y la bandeja de actividades.',
      ].join('\n')
      return { kind:'ask', reason: prior.kind === 'ask' && prior.reason ? prior.reason + '\n\n' + reason : reason, risk:'medium', reversible:true }
    } catch { return { kind:'deny', reason:'Invalid or unbounded initiative goal' } }
  })
}

/** Expose the owner-scoped persistent initiative control through the native tool registry.
 * @param engine - Durable proactivity engine owning the initiative lifecycle.
 * @returns Tool definition for start, status, steering, pause and resume.
 */
export function createFinixAutonomyTool(engine: ProactivityEngine): ToolDefinition {
  return defineTool({
    name: NAME,
    description:'Start one explicitly approved persistent Finix local initiative (creative opportunities and evidence-based review), '
      + 'inspect status, steer the same task, or pause/resume it. Uses safe recurring work while the user is away. '
      + 'This is a schedule receipt, not proof of completed work. No arbitrary actions or model/provider changes.',
    parameters:{
      operation:{ type:'string',required:true,enum:['start','status','steer','pause','resume'] },
      goal:{ type:'string',description:'Exact owner-approved standing goal, required to start.' },
      everyMinutes:{ type:'number',description:'Local review interval 5–60 minutes; defaults to 10. CPU observation continues independently.' },
      drafts:{ type:'boolean',description:'Optional explicit owner approval at start for bounded private inert document and verified numeric recipe drafts. Defaults false; no executable installation or publication.' },
      guidance:{ type:'string',description:'New user instruction to modify the same running initiative, not a new goal or authorization.' },
    },
    output:{ schema:{ type:'object',additionalProperties:true },render:(_args,value)=>[{ type:'text',text:JSON.stringify(value) }] },
    isConcurrencySafe:()=>false,
    async execute(args,exec){
      const owner = exec.agent?.id
      if (!owner) throw new ToolArgsError(['Finix initiative requires an authorized conversation'])
      const tasks = await engine.list()
      const current = tasks.find(task => task.initiative !== undefined && task.targetAgentId === owner
        && task.status !== 'cancelled' && task.status !== 'completed')
      if (args.operation === 'status') {
        if (!current) return { status:'not-configured', identity:'finix' }
        return { status:current.status, identity:'finix', id:current.id, initiative:true,
          next_run_at:current.nextRunAt, revision:current.initiative?.revision ?? 0,
          drafts_allowed:current.initiative?.draftsAllowed===true,
          latest:current.history.at(-1)?.summary ?? null }
      }
      if (args.operation === 'start') {
        const { goal, everyMinutes, drafts } = parameters(args)
        const task = await engine.create({ title:'Finix iniciativa propia', instruction:goal, createdBy:'user',
          targetAgentId:owner, runAt:new Date().toISOString(), recurrence:{ kind:'interval',everyMs:everyMinutes*60_000 },
          catchUp:'latest', delivery:'work', executionPolicy:'companion-local', companionInitiative:true,
          ...(drafts?{ companionInitiativeDrafts:true as const }:{}), attentionMode:'result' })
        return { id:task.id, status:task.status, initiative:true, queued:task.status==='scheduled'||task.status==='running',
          next_run_at:task.nextRunAt, execution_policy:task.executionPolicy ?? 'companion-local',drafts_allowed:task.initiative?.draftsAllowed===true }
      }
      if (!current) throw new ToolArgsError(['No standing initiative belongs to this conversation'])
      if (args.operation === 'steer') {
        const task=await engine.steerInitiative(current.id,owner,args.guidance ?? '')
        return { id:task.id,status:task.status,revision:task.initiative?.revision??0,queued:true,next_run_at:task.nextRunAt }
      }
      const operation:unknown=args.operation
      if(operation==='pause'||operation==='resume'){
        const task=await (args.operation==='pause'?engine.pause(current.id):engine.resume(current.id))
        return { id:task.id,status:task.status,revision:task.initiative?.revision??0,next_run_at:task.nextRunAt }
      }
      throw new ToolArgsError(['Unknown Finix autonomy operation'])
    },
    presentCall:args=>({ card:'generic',title:'Finix · iniciativa autónoma: '+args.operation,kind:args.operation==='status'?'read' as const:'execute' as const }),
  })
}
