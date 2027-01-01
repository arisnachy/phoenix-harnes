import {
  defineTool,
  ToolArgsError,
  type JsonValue,
  type ToolDefinition,
  type ToolRunContext,
} from '@phoenix-ai/dsh-tools'
import { NATIVE_REMINDER_INSTRUCTION,type ProactivityEngine,type ProactivityRecurrence,type ProactivityTask } from './proactivity-engine.ts'
import { activeScheduledMissionScope } from './mission-scope.ts'
import { latestFinixObservation } from './companion-resident.ts'

/** Optional integrations used by the model-facing proactivity tools. */
export interface ProactivityToolOptions {
  readonly resolveDefaultEmailRecipient?: () => Promise<string | undefined>
}

function minutesToMs(value: number | undefined, field: string): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isFinite(value) || value <= 0) throw new ToolArgsError([`${field} must be greater than zero`])
  const ms = Math.round(value * 60_000)
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new ToolArgsError([`${field} is outside the supported range`])
  return ms
}

function positiveInteger(value: number | undefined, field: string): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value <= 0) throw new ToolArgsError([`${field} must be a positive integer`])
  return value
}

function recurrenceView(recurrence: ProactivityRecurrence): JsonValue {
  if (recurrence.kind === 'once') return { kind: 'once' }
  if (recurrence.kind === 'interval') return { kind: 'interval', every_ms: recurrence.everyMs }
  if (recurrence.kind === 'calendar') return {
    kind: 'calendar', unit: recurrence.unit, every: recurrence.every,
    ...(recurrence.timezone === undefined ? {} : { timezone: recurrence.timezone }),
  }
  return {
    kind: 'yearly',
    every_years: recurrence.everyYears,
    ...(recurrence.timezone === undefined ? {} : { timezone: recurrence.timezone }),
  }
}

function taskView(task: ProactivityTask): Record<string, JsonValue> {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    next_run_at: task.nextRunAt,
    recurrence: recurrenceView(task.recurrence),
    catch_up: task.catchUp,
    visibility: task.visibility,
    delivery: task.delivery,
    ...(task.condition === undefined ? {} : { condition: task.condition }),
    sender_identity: task.senderIdentity,
    created_by: task.createdBy,
    ...(task.executionPolicy === undefined ? {} : { execution_policy: task.executionPolicy }),
    ...(task.nativeReminderText===undefined?{}:{ native_reminder_text:task.nativeReminderText }),
    ...(task.attentionMode === undefined ? {} : { attention_mode: task.attentionMode }),
    ...(task.attentionPriority === undefined ? {} : { attention_priority: task.attentionPriority }),
    ...(task.attentionText === undefined ? {} : { attention_text: task.attentionText }),
    history: task.history.slice(-5).map(row => ({
      phase: row.phase,
      scheduled_for: row.scheduledFor,
      idempotency_key: row.idempotencyKey,
      started_at: row.startedAt,
      finished_at: row.finishedAt,
      status: row.status,
      ...(row.summary === undefined ? {} : { summary: row.summary }),
      ...(row.error === undefined ? {} : { error: row.error }),
    })),
  }
}

/**
 * Fence the model-facing native reminder view to its owning conversation.
 * @param task - Existing durable task.
 * @param agentId - Caller conversation.
 */
export function assertNativeReminderOwner(task:ProactivityTask|undefined,agentId:string|undefined):void{
  if(task?.nativeReminderText!==undefined&&task.targetAgentId!==agentId)throw new ToolArgsError(['This reminder belongs to another conversation.'])
}

function explicitReminderRequest(text:string):boolean{
  const normalized=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim().replace(/^[¿¡]+\s*/u,'')
  const direct=normalized.replace(/^(?:(?:por favor,?|please|puedes|podrias|can you|could you)\s+){0,3}/u,'')
  const conditional=/\b(?:cuando|en cuanto|si|whenever|when|if|as soon as)\b/u.test(direct)
    && !/\b(?:cuando (?:sean|sea|den) (?:las|la)|when (?:it is|it's) \d)\b/u.test(direct)
  const asks=/^(?:recuerdame|recordarme|me recuerdas|remind me)\b/u.test(direct)
    ||/^(?:ponme un recordatorio|crea un recordatorio|programa un recordatorio|schedule a reminder)\b/u.test(direct)
  return asks&&!conditional
}
// The real Host records system-prompt/skill snapshots and tool-repair feedback
// as user/message events. They are context, never consent on their own. Any
// other plugin notice or nonhuman message still closes the authorization boundary.
function isReminderContextFrame(source:{ readonly kind:string;readonly plugin?:string;readonly form?:string }):boolean{
  if(source.kind==='plugin')return (source.plugin==='@phoenix-ai/dsh-system-prompt'&&(source.form==='snapshot'||source.form===undefined))
    ||((source.plugin==='time-context'||source.plugin==='tmux-context')&&source.form==='snapshot')
    ||(source.plugin==='agent-loop'&&source.form===undefined)
  return (source.kind==='skill-catalog'&&source.form==='catalog')
    ||(source.kind==='skill-invocation'&&source.form==='instructions')
}
function ownerReminderRequest(exec:ToolRunContext):boolean{
  const session=exec.agent?.session
  const events=session?.events??[]
  const start=events.findLastIndex(event=>event.type==='turn/start')
  if(start<0)return false
  const current=events.slice(start+1).findLast(event=>event.type==='user/message'&&!isReminderContextFrame(event.data.source))
  if(current?.type!=='user/message'||current.data.source.kind!=='user')return false
  const text=current.data.content.filter(block=>block.type==='text').map(block=>block.text).join('\n')
  if(explicitReminderRequest(text))return true
  // A clarification belongs to the immediately preceding turn, not an older
  // human request separated by a plugin notification or an unattended mission.
  const previousStart=events.slice(0,start).findLastIndex(event=>event.type==='turn/start')
  const clarification=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trimStart()
  const time=/^(?:a las|para las|manana|hoy|at |tomorrow|today)\b/u.test(clarification)||/^\d{1,2}[:\/]/u.test(clarification)
  const day=/^el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/u.test(clarification)
  if(previousStart<0||text.length>100||(!time&&!day))return false
  const preceding=events.slice(previousStart+1,start)
  const prior=preceding.findLast(event=>event.type==='user/message'&&!isReminderContextFrame(event.data.source))
  return prior?.type==='user/message'&&prior.data.source.kind==='user'
    &&explicitReminderRequest(prior.data.content.filter(block=>block.type==='text').map(block=>block.text).join('\n'))
    &&!preceding.some(event=>event.type==='tool/call'&&event.data.name==='phoenix_reminder_create')
}

// A rejected static reminder cannot become an executable scheduled task by
// retrying a different tool. Match the literal attempted reminder within the current turn.
function isStaticReminderFallback(exec:ToolRunContext,title:string,instruction:string):boolean{
  const session=exec.agent?.session
  const events=session?.events??[]
  const start=events.findLastIndex(event=>event.type==='turn/start')
  if(start<0)return false
  return events.slice(start+1).some((event)=>{
    if(event.type!=='tool/call'||event.data.name!=='phoenix_reminder_create')return false
    try{
      const raw:unknown=JSON.parse(event.data.arguments)
      if(typeof raw!=='object'||raw===null||!('text' in raw)||typeof raw.text!=='string')return false
      const text=raw.text.trim()
      return text.length>0&&text.length<=512&&(title.trim()===text||(text.length>=8&&instruction.includes(text)))
    }catch{return false}
  })
}
function targetAgent(exec: ToolRunContext): string | undefined {
  return exec.agent?.id
}

function normalizedEmail(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 320 || !trimmed.includes('@') || /\s/u.test(trimmed)) return undefined
  return trimmed
}

async function emailRecipient(
  delivery: 'chat' | 'email' | 'work' | undefined,
  explicit: string | undefined,
  options: ProactivityToolOptions,
): Promise<string | undefined> {
  const direct = normalizedEmail(explicit)
  if (delivery !== 'email') return explicit
  if (explicit !== undefined && direct === undefined) {
    throw new ToolArgsError(['recipient must be a valid email address for email delivery'])
  }
  if (direct !== undefined) return direct
  const resolved = normalizedEmail(await options.resolveDefaultEmailRecipient?.())
  if (resolved === undefined) {
    throw new ToolArgsError([
      'email delivery requires a recipient or a connected Google account whose email address can be resolved',
    ])
  }
  return resolved
}

function recurrence(args: {
  everyMinutes?: number
  everyWeeks?: number
  everyMonths?: number
  everyYears?: number
  timezone?: string
}): ProactivityRecurrence | undefined {
  const everyMs = minutesToMs(args.everyMinutes, 'everyMinutes')
  const everyWeeks = positiveInteger(args.everyWeeks, 'everyWeeks')
  const everyMonths = positiveInteger(args.everyMonths, 'everyMonths')
  const everyYears = positiveInteger(args.everyYears, 'everyYears')
  if ([everyMs, everyWeeks, everyMonths, everyYears].filter(value => value !== undefined).length > 1) {
    throw new ToolArgsError(['only one of everyMinutes, everyWeeks, everyMonths and everyYears may be set'])
  }
  // One-shot and interval tasks are anchored by runAt itself. If runAt already
  // carries an explicit UTC offset, a supplied timezone is harmless context
  // and must not make an otherwise valid task fail. Calendar timezone semantics
  // are only persisted for yearly recurrence, where local wall-clock time must
  // survive DST/rule changes.
  if (everyMs !== undefined) return { kind: 'interval', everyMs }
  if (everyWeeks !== undefined) {
    return { kind: 'calendar', unit: 'week', every: everyWeeks,
      ...(args.timezone === undefined ? {} : { timezone: args.timezone }) }
  }
  if (everyMonths !== undefined) {
    return { kind: 'calendar', unit: 'month', every: everyMonths,
      ...(args.timezone === undefined ? {} : { timezone: args.timezone }) }
  }
  if (everyYears !== undefined) {
    return { kind: 'yearly', everyYears, ...(args.timezone === undefined ? {} : { timezone: args.timezone }) }
  }
  return undefined
}

function validReminderInstant(input:string):boolean{
  const parts=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):(\d{2}))$/u.exec(input)
  if(!parts)return false
  const year=Number(parts[1]),month=Number(parts[2]),day=Number(parts[3])
  const hour=Number(parts[4]),minute=Number(parts[5]),second=Number(parts[6]??'0')
  const offsetHours=Number(parts[9]??'0'),offsetMinutes=Number(parts[10]??'0')
  return year>=100&&month>=1&&month<=12&&day>=1&&day<=new Date(Date.UTC(year,month,0)).getUTCDate()
    &&hour<24&&minute<60&&second<60&&offsetHours<=14&&offsetMinutes<60&&(offsetHours!==14||offsetMinutes===0)
    &&parts[7]!=='-00:00'&&Number.isFinite(Date.parse(input))&&Date.parse(input)>=Date.now()-60_000
}

/**
 * Schedule a static owner-requested reminder, not future agent execution.
 * @param engine - Existing durable scheduler.
 * @returns Native reminder creation tool.
 */
export function createNativeReminderTool(engine:ProactivityEngine):ToolDefinition{
  return defineTool({
    name:'phoenix_reminder_create',
    description:'Schedule an explicit human-requested reminder as a silent native chat notice without waking any model. '
      +'Do not use for research, sending mail, device actions or autonomous background work. Ask for an exact time if unknown.',
    parameters:{
      text:{ type:'string',required:true,description:'Concise literal reminder text, not an action for Phoenix.' },
      runAt:{ type:'string',required:true,description:'Exact ISO-8601 time including offset or Z.' },
      everyMinutes:{ type:'number' },everyWeeks:{ type:'number' },everyMonths:{ type:'number' },
      everyYears:{ type:'number' },timezone:{ type:'string' },catchUp:{ type:'string',enum:['latest','skip'] },
    },
    output:{ schema:{ type:'object',additionalProperties:true },render:(_args,value)=>[{ type:'text',text:JSON.stringify(value) }] },
    async execute(args,exec){
      const agentId=targetAgent(exec),text=args.text.trim()
      if(agentId===undefined||!ownerReminderRequest(exec))throw new ToolArgsError(['A direct human reminder request in this conversation is required.'])
      if(!validReminderInstant(args.runAt))
        throw new ToolArgsError(['Specify a future exact ISO-8601 reminder time with an offset.'])
      const schedule=recurrence(args)
      const task=await engine.create({ title:('Recordatorio: '+text).slice(0,120),instruction:NATIVE_REMINDER_INSTRUCTION,
        nativeReminderText:text,runAt:args.runAt,createdBy:'user',targetAgentId:agentId,delivery:'chat',
        catchUp:args.catchUp??'latest',...(schedule===undefined?{}:{ recurrence:schedule }) })
      return taskView(task)
    },
  })
}

/**
 * Create the model-facing tool that schedules durable proactive work.
 * @param engine - Host-owned proactivity engine that persists and executes scheduled tasks.
 * @param options - Optional integrations used while resolving delivery defaults.
 * @returns Tool definition exposed to the model for durable task creation.
 */
export function createProactivityCreateTool(
  engine: ProactivityEngine,
  options: ProactivityToolOptions = {},
): ToolDefinition {
  return defineTool({
    name: 'phoenix_task_create',
    description: 'Create durable scheduled work for Phoenix. For a plain timed reminder use phoenix_reminder_create, never this tool as fallback. Use scheduled work for follow-ups, recurring background intelligence, future office tasks, annual dates such as birthdays, private surprise preparation, and explicitly requested email delivery. For "send/email this now", use a one-shot task with runAt set to the current time and delivery=email. delivery=work can maintain an ongoing user objective in the background. Tasks survive Phoenix restarts and catch up after the computer was off.',
    parameters: {
      title: { type: 'string', required: true },
      instruction: { type: 'string', required: true },
      runAt: { type: 'string', required: true, description: 'ISO-8601 date-time for the next delivery occurrence, including the intended UTC offset when known.' },
      requestedByUser: { type: 'boolean', description: 'True when the user explicitly requested this task; false/omitted for Phoenix-initiated work.' },
      everyMinutes: { type: 'number', description: 'Optional anchored recurrence interval in minutes, for example 1440 for daily or 21600 for every 15 days.' },
      everyWeeks: { type: 'number', description: 'Optional weekly recurrence at the same local clock time, e.g. 1 for every Monday when runAt is a Monday. Supply timezone to handle DST.' },
      everyMonths: { type: 'number', description: 'Optional monthly recurrence at the same local clock time and original day of month; a 31st is clamped to shorter months without losing the original anchor.' },
      everyYears: { type: 'number', description: 'Optional calendar recurrence in years. Use 1 for birthdays and anniversaries. Mutually exclusive with everyMinutes.' },
      timezone: { type: 'string', description: 'IANA timezone for weekly, monthly and yearly calendar recurrences (for example America/Santo_Domingo). Preserves local wall-clock time across DST. Optional for one-shot/interval tasks.' },
      catchUp: { type: 'string', enum: ['latest', 'all', 'skip'] },
      visibility: { type: 'string', enum: ['visible', 'surprise'] },
      revealAt: { type: 'string', description: 'Optional ISO-8601 time before which an unrevealed surprise is omitted from ordinary task listings. For recurring surprises, omit this to hide each occurrence until its own delivery time.' },
      preparationInstruction: { type: 'string', description: 'Private preparation work to run before each delivery occurrence.' },
      prepareLeadMinutes: { type: 'number', description: 'How many minutes before delivery private preparation starts.' },
      delivery: { type: 'string', enum: ['chat', 'email', 'work'] },
      senderIdentity: { type: 'string', enum: ['user', 'harness', 'auto'] },
      recipient: { type: 'string', description: 'Optional delivery recipient, normally an email address for email tasks.' },
      attentionMode: { type: 'string', enum: ['auto', 'result', 'upcoming', 'off'], description: 'Controls the quiet Phoenix home feed. auto surfaces material background results and useful one-shot/upcoming context; off never surfaces this task there.' },
      attentionPriority: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Relative ranking for useful home-feed signals. Do not mark routine work high.' },
      attentionText: { type: 'string', description: 'Optional concise user-facing reason an upcoming occurrence matters. Keep it short and specific.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => [{
        type: 'text',
        text: args.visibility === 'surprise'
          ? JSON.stringify({ id: value.id, status: value.status, next_run_at: value.next_run_at, visibility: 'surprise' })
          : JSON.stringify(value),
      }],
    },
    async execute(args, exec) {
      if(isStaticReminderFallback(exec,args.title,args.instruction))
        throw new ToolArgsError(['Use phoenix_reminder_create for this static reminder; do not convert it into agent work.'])
      const schedule = recurrence(args)
      const prepareLeadMs = minutesToMs(args.prepareLeadMinutes, 'prepareLeadMinutes')
      if ((args.preparationInstruction === undefined) !== (prepareLeadMs === undefined)) {
        throw new ToolArgsError(['preparationInstruction and prepareLeadMinutes must be supplied together'])
      }
      const agentId = targetAgent(exec)
      const automaticScope = args.requestedByUser === true || exec.agent === undefined
        ? undefined : activeScheduledMissionScope(exec.agent.session)
      const recipient = await emailRecipient(args.delivery, args.recipient, options)
      const task = await engine.create({
        title: args.title,
        instruction: args.instruction,
        runAt: args.runAt,
        createdBy: args.requestedByUser === true ? 'user' : 'harness',
        ...(schedule === undefined ? {} : { recurrence: schedule }),
        ...(args.catchUp === undefined ? {} : { catchUp: args.catchUp }),
        ...(args.visibility === undefined ? {} : { visibility: args.visibility }),
        ...(args.revealAt === undefined ? {} : { revealAt: args.revealAt }),
        ...(args.preparationInstruction === undefined ? {} : { preparationInstruction: args.preparationInstruction }),
        ...(prepareLeadMs === undefined ? {} : { prepareLeadMs }),
        ...(args.delivery === undefined ? {} : { delivery: args.delivery }),
        ...(args.senderIdentity === undefined ? {} : { senderIdentity: args.senderIdentity }),
        ...(recipient === undefined ? {} : { recipient }),
        ...(args.attentionMode === undefined ? {} : { attentionMode: args.attentionMode }),
        ...(args.attentionPriority === undefined ? {} : { attentionPriority: args.attentionPriority }),
        ...(args.attentionText === undefined ? {} : { attentionText: args.attentionText }),
        ...(agentId === undefined ? {} : { targetAgentId: agentId }),
        // Explicit human schedules survive the current conversation; model-
        // initiated followups are fenced to the active UME mission instead.
        ...(automaticScope === undefined ? {} : { missionScope: automaticScope }),
      })
      return taskView(task)
    },
    presentCall(args) {
      if (args.visibility === 'surprise') return { card: 'generic', title: 'Phoenix private preparation', kind: 'execute' }
      return { card: 'generic', title: `Schedule: ${args.title}`, kind: 'execute', rawInput: args.runAt }
    },
  })
}

/**
 * Create a durable condition watch that stays silent until its condition is verified true.
 * @param engine - Host-owned proactivity engine that persists and executes condition watches.
 * @returns Tool definition exposed to the model for durable condition monitoring.
 */
export function createProactivityWatchTool(engine: ProactivityEngine): ToolDefinition {
  return defineTool({
    name: 'phoenix_watch_create',
    description: 'Create a durable condition watch. Phoenix checks privately on an anchored interval and sends one notification only when the condition is verified true; false checks remain silent. Use an event-driven connector/webhook instead when one already exists. Polling watches are limited to once per hour or slower.',
    parameters: {
      title: { type: 'string', required: true },
      condition: { type: 'string', required: true, description: 'Objective condition to verify. For an explicit Gmail alert use gmail-query: followed by the authorized Gmail query.' },
      notificationInstruction: { type: 'string', required: true, description: 'What Phoenix should tell the user after the condition becomes true.' },
      runAt: { type: 'string', required: true, description: 'ISO-8601 date-time for the first check, including the intended UTC offset when known.' },
      everyMinutes: { type: 'number', required: true, description: 'Check interval in minutes. Must be at least 60.' },
      requestedByUser: { type: 'boolean', description: 'True when the user explicitly requested this watch.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const everyMs = minutesToMs(args.everyMinutes, 'everyMinutes')
      if (everyMs === undefined || everyMs < 60 * 60_000) {
        throw new ToolArgsError(['everyMinutes must be at least 60 for condition watches'])
      }
      const agentId = targetAgent(exec)
      const automaticScope = args.requestedByUser === true || exec.agent === undefined
        ? undefined : activeScheduledMissionScope(exec.agent.session)
      if (args.condition.startsWith('gmail-query:')) {
        const query = args.condition.slice('gmail-query:'.length).trim()
        if (!agentId || args.requestedByUser !== true || !query || query.length > 512) {
          throw new ToolArgsError(['Gmail watches need an explicit user request, a target conversation and a bounded query.'])
        }
      }
      const task = await engine.create({
        title: args.title,
        condition: args.condition,
        instruction: args.notificationInstruction,
        runAt: args.runAt,
        createdBy: args.requestedByUser === true ? 'user' : 'harness',
        recurrence: { kind: 'interval', everyMs },
        catchUp: 'latest',
        delivery: 'chat',
        attentionMode: 'off',
        ...(agentId === undefined ? {} : { targetAgentId: agentId }),
        // Explicit human schedules survive the current conversation; model-
        // initiated followups are fenced to the active UME mission instead.
        ...(automaticScope === undefined ? {} : { missionScope: automaticScope }),
      })
      return taskView(task)
    },
    presentCall(args) {
      return { card: 'generic', title: `Watch: ${args.title}`, kind: 'execute', rawInput: args.condition }
    },
  })
}

/**
 * Create the ordinary task-list tool; unrevealed surprise tasks remain absent.
 * @param engine - Host-owned proactivity engine used to read scheduled task state.
 * @returns Tool definition exposed to the model for listing visible scheduled tasks.
 */
export function createProactivityListTool(engine: ProactivityEngine): ToolDefinition {
  return defineTool({
    name: 'phoenix_task_list',
    description: 'List Phoenix scheduled tasks and recent execution state. Unrevealed surprises are intentionally excluded.',
    parameters: {},
    output: {
      schema: { type: 'array', items: { type: 'object', additionalProperties: true } },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(_args,exec) {
      return (await engine.list()).filter(task=>task.nativeReminderText===undefined||task.targetAgentId===exec.agent?.id).map(taskView)
    },
    presentCall() {
      return { card: 'generic', title: 'Phoenix tasks', kind: 'read' }
    },
  })
}

function managementTool(
  name: 'phoenix_task_pause' | 'phoenix_task_resume' | 'phoenix_task_cancel' | 'phoenix_task_run_now',
  description: string,
  verb: string,
  operation: (id: string) => Promise<ProactivityTask>,
  engine:ProactivityEngine,
): ToolDefinition {
  return defineTool({
    name,
    description,
    parameters: { id: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args,exec) {
      assertNativeReminderOwner(await engine.get(args.id),exec.agent?.id)
      return taskView(await operation(args.id))
    },
    presentCall(args) { return { card: 'generic', title: `${verb} task`, kind: 'execute', rawInput: args.id } },
  })
}

/** Report the companion's last persisted self-observation without starting a model.
 * @param engine - Shared durable task engine.
 * @returns Read-only companion status tool.
 */
export function createFinixStatusTool(engine: ProactivityEngine): ToolDefinition {
  return defineTool({
    name: 'phoenix_finix_status',
    description: 'Read Finix resident identity, scheduler state, last verified self-observation, proposed next action and bounded still-current pending review findings. An unresolved finding is not proof of repair or permission to act. Absence of fresh evidence means unknown. Does not start a model.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute() {
      const tasks = await engine.list()
      const task = tasks.find(item => item.executionPolicy === 'companion-resident')
      const latest = latestFinixObservation(tasks)
      return { identity: 'finix', status: task?.status ?? 'unknown', next_run_at: task?.nextRunAt ?? null,
        observed_at: latest?.at ?? null, observation: latest === undefined ? null : { ...latest.observation } }
    },
    presentCall() { return { card: 'generic', title: 'Finix · status', kind: 'read' } },
  })
}

/** Delegate bounded, local-only research via the durable scheduler, never another provider.
 * @param engine - Shared durable task engine.
 * @returns Local companion delegation tool.
 */
export function createFinixDelegateTool(engine: ProactivityEngine): ToolDefinition {
  return defineTool({
    name: 'phoenix_finix_delegate',
    description: 'Queue one bounded read-only task for Finix using its isolated local companion policy. Use when the user addresses @Finix or explicitly requests Finix work. A queued receipt is not a completed answer. Results appear in the companion/task feed. No external writes, shell, or remote model fallback.',
    parameters: {
      title: { type: 'string', required: true },
      instruction: { type: 'string', required: true },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const title = args.title.trim()
      const instruction = args.instruction.trim()
      const id = targetAgent(exec)
      if (id === undefined || title.length === 0 || title.length > 120 || instruction.length === 0 || instruction.length > 6000) {
        throw new ToolArgsError(['Finix requires a current session and a bounded title and instruction'])
      }
      const existing = (await engine.list()).find(task => task.executionPolicy === 'companion-local'
        && task.targetAgentId === id && task.title === title && task.instruction === instruction
        && (task.status === 'scheduled' || task.status === 'running'))
      if (existing !== undefined) return taskView(existing)
      return taskView(await engine.create({ title, instruction, createdBy: 'user', runAt: new Date().toISOString(),
        targetAgentId: id, delivery: 'work', executionPolicy: 'companion-local', attentionMode: 'result' }))
    },
    presentCall(args) { return { card: 'generic', title: 'Finix · ' + args.title, kind: 'execute' } },
  })
}

/**
 * Create all model-facing task tools backed by one host-owned engine.
 * @param engine - Host-owned proactivity engine shared by the returned task tools.
 * @param options - Optional integrations shared by the returned task tools.
 * @returns Readonly collection of task-management tool definitions.
 */
export function createProactivityTools(
  engine: ProactivityEngine,
  options: ProactivityToolOptions = {},
): readonly ToolDefinition[] {
  return [
    createProactivityCreateTool(engine, options),
    createNativeReminderTool(engine),
    createProactivityWatchTool(engine),
    createProactivityListTool(engine),
    defineTool({
      name: 'phoenix_task_update',
      description: 'Edit an ordinary future or paused visible task in place on explicit user request. Preserves identity, history, delivery and permissions. runAt is optional UTC ISO-8601.',
      parameters: {
        id: { type: 'string', required: true },
        title: { type: 'string' },
        instruction: { type: 'string' },
        runAt: { type: 'string' },
        catchUp: { type: 'string', enum: ['latest', 'all', 'skip'] },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args,exec) {
        assertNativeReminderOwner(await engine.get(args.id),exec.agent?.id)
        return taskView(await engine.update(args.id, {
          ...(args.title === undefined ? {} : { title: args.title }),
          ...(args.instruction === undefined ? {} : { instruction: args.instruction }),
          ...(args.runAt === undefined ? {} : { runAt: args.runAt }),
          ...(args.catchUp === undefined ? {} : { catchUp: args.catchUp }),
        }))
      },
      presentCall(args) { return { card: 'generic', title: 'Edit task', kind: 'execute', rawInput: args.id } },
    }),
    managementTool('phoenix_task_run_now', 'Bring the next scheduled occurrence forward on explicit user request. Resets recurrence anchor. Returns queued schedule, not completion.', 'Queue now', id => engine.runNow(id),engine),
    createFinixStatusTool(engine),
    createFinixDelegateTool(engine),
    managementTool('phoenix_task_pause', 'Pause a scheduled Phoenix task without changing its recurrence anchor.', 'Pause', id => engine.pause(id),engine),
    managementTool('phoenix_task_resume', 'Resume a paused or failed Phoenix task at its still-pending occurrence.', 'Resume', id => engine.resume(id),engine),
    managementTool('phoenix_task_cancel', 'Permanently cancel a Phoenix scheduled task.', 'Cancel', id => engine.cancel(id),engine),
  ]
}
