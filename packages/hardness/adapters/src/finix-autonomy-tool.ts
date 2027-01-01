/** Owner-approved local initiatives with durable, scoped steering. */
import type { Context } from '@phoenix-ai/cordis'
import { defineTool, ToolArgsError, type PreToolDecision, type ToolDefinition } from '@phoenix-ai/dsh-tools'
import { FINIX_DISCOVERY_SCOPE, FINIX_DISCOVERY_TITLE, initiativeName, type ProactivityEngine, type ProactivityTask } from './proactivity-engine.ts'

const NAME = 'phoenix_finix_autonomy'

function parameters(value: unknown): { goal: string; everyMinutes: number; drafts: boolean; name?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ToolArgsError(['Invalid Finix initiative'])
  const raw = value as { goal?: unknown; everyMinutes?: unknown; drafts?: unknown; name?: unknown; initiativeId?: unknown }
  const goal = typeof raw.goal === 'string' ? raw.goal.trim() : ''
  const everyMinutes = raw.everyMinutes ?? 10
  if (!goal || goal.length > 1500 || typeof everyMinutes !== 'number' || !Number.isSafeInteger(everyMinutes)
    || everyMinutes < 5 || everyMinutes > 60 || (raw.drafts!==undefined&&typeof raw.drafts!=='boolean')) throw new ToolArgsError(['Give a bounded goal and cadence between 5 and 60 minutes'])
  if (raw.initiativeId !== undefined) throw new ToolArgsError(['Start a separate initiative without an existing ID.'])
  const name = raw.name === undefined ? undefined : initiativeName(raw.name)
  return { goal, everyMinutes, drafts:raw.drafts===true, ...(name === undefined ? {} : { name }) }
}

function discoveryParameters(value: unknown): { everyMinutes: number; drafts: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ToolArgsError(['Invalid autonomous discovery'])
  const raw = value as Record<string, unknown>
  if (Object.keys(raw).some(key => !['operation', 'everyMinutes', 'drafts'].includes(key))) {
    throw new ToolArgsError(['Autonomous discovery does not accept predefined missions or other scope fields'])
  }
  const everyMinutes = raw.everyMinutes ?? 15
  if (typeof everyMinutes !== 'number' || !Number.isSafeInteger(everyMinutes) || everyMinutes < 5 || everyMinutes > 60
    || (raw.drafts !== undefined && typeof raw.drafts !== 'boolean')) throw new ToolArgsError(['Choose a discovery interval from 5 to 60 minutes'])
  return { everyMinutes, drafts: raw.drafts === true }
}

function portfolioParameters(value: unknown): { name: string; goal: string; everyMinutes: number; drafts: boolean }[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ToolArgsError(['Invalid Finix portfolio'])
  const entry = value as Record<string, unknown>
  if (Object.keys(entry).some(key => key !== 'operation' && key !== 'initiatives') || !Array.isArray(entry.initiatives)
    || entry.initiatives.length < 1 || entry.initiatives.length > 4) throw new ToolArgsError(['Review one to four named initiatives'])
  const names = new Set<string>()
  return (entry.initiatives as unknown[]).map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => !['name', 'goal', 'everyMinutes', 'drafts'].includes(key))) throw new ToolArgsError(['Invalid portfolio initiative fields'])
    const parsed = parameters(item)
    if (parsed.name === undefined || names.has(parsed.name.toLowerCase())) throw new ToolArgsError(['Every initiative needs a distinct name'])
    names.add(parsed.name.toLowerCase())
    return { ...parsed, name: parsed.name }
  })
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
    if(raw===null||typeof raw!=='object'||Array.isArray(raw))return prior
    const operation=(raw as { operation?:unknown }).operation
    if(operation!=='start'&&operation!=='start-portfolio'&&operation!=='start-discovery')return prior
    if (!exec.agent?.id) return { kind:'deny', reason:'An authorized owner conversation is required' }
    try {
      if (operation === 'start-discovery') {
        if (exec.agent.session.header.origin === 'subagent') return { kind:'deny', reason:'An authorized root conversation must review autonomous discovery' }
        const { everyMinutes, drafts } = discoveryParameters(raw)
        const reason = [
          'Autorizar exploración autónoma: los objetivos los elige Fénix, no se precargan misiones.',
          'Cada ' + String(everyMinutes) + ' minutos, cuando tus tareas y los recursos lo permitan.',
          'Puede detectar oportunidades, elegir una misión y hacer pruebas puras con datos agregados autorizados.',
          drafts ? 'Puede guardar borradores privados inertes; máximo 16, sin instalación automática.' : 'Sin almacenamiento de borradores.',
          'No lee cuentas, archivos privados ni conversaciones; no envía, gasta, publica, instala ni modifica permisos.',
          'Puedes revisar, dirigir, pausar o cancelar la exploración en esta conversación.',
        ].join('\n')
        return { kind:'ask', reason: prior.kind === 'ask' && prior.reason ? prior.reason + '\n\n' + reason : reason, risk:'medium', reversible:true }
      }
      if (operation === 'start-portfolio') {
        if (exec.agent.session.header.origin === 'subagent') return { kind:'deny', reason:'An authorized root conversation must review the portfolio' }
        const lines = portfolioParameters(raw)
        const reason = [
          `Activar ${lines.length} iniciativas persistentes de Finix en esta conversación. Se guardan juntas o ninguna.`,
          'Trabajan bajo tus prioridades y recursos: lectura autorizada y pruebas puras. No envíos, gastos, publicación, cambios externos ni instalación.',
          ...lines.map(line => `${line.name} · Cada ${line.everyMinutes} min · Borradores privados inertes: ${line.drafts ? 'sí' : 'no'}\n${line.goal}`),
          'Puedes pausar, cancelar y revisar cada iniciativa por separado.',
        ].join('\n')
        return { kind:'ask', reason: prior.kind === 'ask' && prior.reason ? prior.reason + '\n\n' + reason : reason, risk:'medium', reversible:true }
      }
      const { goal, everyMinutes, drafts, name } = parameters(raw)
      const reason = [
        'Autorizar una misión propia de Finix, persistente hasta pausarla o cancelarla.',
        ...(name === undefined ? [] : ['Nombre: ' + name]),
        'Objetivo: ' + goal, 'Ciclos locales cada ' + String(everyMinutes) + ' minutos, subordinados a tu actividad y al estado de los recursos.',
        'Sólo datos agregados, herramientas de lectura autorizadas y pruebas puras; sin correos, cambios externos, GPU ajena ni publicación.',
        drafts?'Permitir además borradores privados e inertes de documentos y recetas numéricas verificadas; máximo 16, sin ejecución, permisos ni instalación automática.':'Sólo propuestas de lectura y pruebas puras, sin borradores.',
        'Las propuestas nuevas se guardan para esta conversación y la bandeja de actividades.',
      ].join('\n')
      return { kind:'ask', reason: prior.kind === 'ask' && prior.reason ? prior.reason + '\n\n' + reason : reason, risk:'medium', reversible:true }
    } catch { return { kind:'deny', reason:'Invalid or unbounded initiative goal' } }
  })
}

function initiativeReceipt(task: ProactivityTask) {
  return { status: task.status, identity: 'finix', id: task.id, initiative: true,
    name: task.initiative?.name ?? null, goal: task.instruction,
    ...(task.initiative?.discovery === true ? { discovery: true } : {}),
    next_run_at: task.nextRunAt, revision: task.initiative?.revision ?? 0,
    drafts_allowed: task.initiative?.draftsAllowed === true, latest: task.history.at(-1)?.summary ?? null,
    next_experiment: task.initiative?.nextExperiment === undefined ? null : { ...task.initiative.nextExperiment,
      state: task.initiative.nextExperiment.revision === task.initiative.revision ? task.initiative.nextExperiment.state : 'superseded' } }
}

/** Expose the owner-scoped persistent initiative control through the native tool registry.
 * @param engine - Durable proactivity engine owning the initiative lifecycle.
 * @returns Tool definition for start, status, steering, pause and resume.
 */
export function createFinixAutonomyTool(engine: ProactivityEngine): ToolDefinition {
  return defineTool({
    name: NAME,
    description:'Use start-discovery when the user wants Finix to choose its own creative missions instead of supplying fixed goals. It reviews only a bounded exploration scope, with no predefined goal or name. '
      + 'Use start or start-portfolio for specific owner-supplied goals; the built-in approval reviews 1-4 named goals together for a portfolio. '
      + 'When the user requests a review before activation and has provided the goals, call this operation directly to show its approval card. '
      + 'No initiatives are saved until approval succeeds. Do not ask for the same approval with ask_user_question; ask only for missing details. '
      + 'List this conversation’s initiatives; select the exact ID for status, steer, pause, resume or cancel when several exist. '
      + 'This is a schedule receipt, not proof of completed work. No arbitrary actions or model/provider changes.',
    parameters:{
      operation:{ type:'string',required:true,enum:['start','start-portfolio','start-discovery','list','status','steer','pause','resume','cancel'] },
      initiatives:{ type:'array',description:'For start-portfolio only, one to four named objectives shown in one native owner review and committed atomically only after approval.',
        items:{ type:'object',additionalProperties:false,properties:{
          name:{ type:'string',required:true },goal:{ type:'string',required:true },everyMinutes:{ type:'number' },drafts:{ type:'boolean' },
        } } },
      goal:{ type:'string',description:'Exact owner-approved standing goal, required for start only; omit for start-discovery.' },
      name:{ type:'string',description:'Optional distinct owner-approved label for a new initiative, 1-80 characters.' },
      initiativeId:{ type:'string',description:'Exact ID from this conversation’s initiative list; required for control when multiple exist.' },
      everyMinutes:{ type:'number',description:'Local review interval 5–60 minutes; defaults to 10. CPU observation continues independently.' },
      drafts:{ type:'boolean',description:'Optional explicit owner approval at start for bounded private inert document and verified numeric recipe drafts. Defaults false; no executable installation or publication.' },
      guidance:{ type:'string',description:'New user instruction to modify the same running initiative, not a new goal or authorization.' },
    },
    output:{ schema:{ type:'object',additionalProperties:true },render:(_args,value)=>[{ type:'text',text:JSON.stringify(value) }] },
    isConcurrencySafe:()=>false,
    async execute(args,exec){
      const owner = exec.agent?.id
      if (!owner) throw new ToolArgsError(['Finix initiative requires an authorized conversation'])
      const tasks = (await engine.list()).filter(task => task.initiative !== undefined && task.targetAgentId === owner
        && task.status !== 'cancelled' && task.status !== 'completed')
      if (args.operation === 'list') return { identity: 'finix', initiatives: tasks.map(initiativeReceipt) }
      if (args.operation === 'start-discovery') {
        if (exec.agent.session.header.origin === 'subagent') throw new ToolArgsError(['An authorized root conversation must review autonomous discovery'])
        const { everyMinutes, drafts } = discoveryParameters(args)
        const task = await engine.create({ title: FINIX_DISCOVERY_TITLE, instruction: FINIX_DISCOVERY_SCOPE,
          createdBy: 'user', targetAgentId: owner, runAt: new Date().toISOString(),
          recurrence: { kind: 'interval', everyMs: everyMinutes * 60_000 },
          catchUp: 'latest', delivery: 'work', executionPolicy: 'companion-local', companionInitiative: true,
          companionDiscovery: true, ...(drafts ? { companionInitiativeDrafts: true as const } : {}), attentionMode: 'result' })
        return { ...initiativeReceipt(task), queued: task.status === 'scheduled' || task.status === 'running' }
      }
      if (args.operation === 'start-portfolio') {
        if (exec.agent.session.header.origin === 'subagent') throw new ToolArgsError(['An authorized root conversation must review the portfolio'])
        const lines = portfolioParameters(args)
        const saved = await engine.createInitiativePortfolio(owner, lines)
        return { identity: 'finix', initiatives: saved.map(initiativeReceipt) }
      }
      if (args.operation === 'start') {
        const { goal, everyMinutes, drafts, name } = parameters(args)
        const task = await engine.create({ title: name ?? 'Finix iniciativa propia', instruction: goal, createdBy: 'user',
          targetAgentId: owner, runAt: new Date().toISOString(), recurrence: { kind: 'interval', everyMs: everyMinutes * 60_000 },
          catchUp: 'latest', delivery: 'work', executionPolicy: 'companion-local', companionInitiative: true,
          ...(name === undefined ? {} : { companionInitiativeName: name }),
          ...(drafts ? { companionInitiativeDrafts: true as const } : {}), attentionMode: 'result' })
        return { id: task.id, name: task.initiative?.name ?? null, status: task.status, initiative: true,
          queued: task.status === 'scheduled' || task.status === 'running', next_run_at: task.nextRunAt,
          execution_policy: task.executionPolicy ?? 'companion-local', drafts_allowed: task.initiative?.draftsAllowed === true }
      }
      const current = args.initiativeId === undefined ? tasks.length === 1 ? tasks[0] : undefined
        : tasks.find(task => task.id === args.initiativeId)
      if (args.initiativeId !== undefined && !current) throw new ToolArgsError(['Initiative not available in this conversation'])
      if (args.operation === 'status') {
        if (current) return initiativeReceipt(current)
        return tasks.length === 0 ? { status: 'not-configured', identity: 'finix' }
          : { status: 'selection-required', identity: 'finix', initiatives: tasks.map(initiativeReceipt) }
      }
      if (!current) throw new ToolArgsError(['Select one initiative ID from this conversation'])
      if (args.operation === 'steer') {
        const task = await engine.steerInitiative(current.id, owner, args.guidance ?? '')
        return { id: task.id, status: task.status, revision: task.initiative?.revision ?? 0, queued: true, next_run_at: task.nextRunAt }
      }
      const operation: unknown = args.operation
      if (operation === 'pause' || operation === 'resume' || operation === 'cancel') {
        const task = await (operation === 'pause' ? engine.pause(current.id) : operation === 'resume'
          ? engine.resume(current.id) : engine.cancel(current.id))
        return { id: task.id, status: task.status, revision: task.initiative?.revision ?? 0, next_run_at: task.nextRunAt }
      }
      throw new ToolArgsError(['Unknown Finix autonomy operation'])
    },
    presentCall:args=>({ card:'generic',title:'Finix · iniciativa autónoma: '+args.operation,kind:args.operation==='status'||args.operation==='list'?'read' as const:'execute' as const }),
  })
}
