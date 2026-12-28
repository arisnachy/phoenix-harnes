import { FinixFriend, friendFor, finixFriendName, useFinixAvatarStyle } from './FinixFriends.tsx'
import { memo } from 'react'
import { MarkdownText } from '@phoenix-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
import {
  KIRA_ROSTER, kiraTeamSpecialistOf,
} from './KiraTeamsDock.tsx'
import {
  ModelActivityAvatar,
  ModelEngineBadge,
  type ModelAvatarKind,
} from './ModelActivityAvatar.tsx'
import type {
  KiraTeamMessageChatData,
} from '@phoenix-ai/dsh-client-ui-conversation/client'
import { NS, type KiraTeamsKey } from './locales.ts'
import css from './TeamChatMessage.module.css'
import { useLivingTeamNames, teamVisibleName } from './team-customization-react.ts'
import { formatTeamMarkdown } from './team-markdown.ts'

interface TeamIdentity {
  readonly name: string
  readonly role: string
  readonly kind: ModelAvatarKind
}

function slug(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')
}

const SKILL_ROLE: Readonly<Record<string, string>> = {
  design: 'Diseño',
  product: 'Producto / UX',
  engineering: 'Programación',
  research: 'Investigación',
  knowledge: 'Conocimiento',
  integration: 'Integración',
  data: 'Datos / análisis',
  testing: 'QA / pruebas',
  risk: 'Riesgo / revisión',
  recovery: 'Recuperación / soporte',
  automation: 'Automatización',
  orchestration: 'Coordinación',
  planning: 'Planificación',
  writing: 'Documentación',
  quality: 'Calidad / revisión',
  security: 'Seguridad',
  analysis: 'Análisis',
  browser: 'Navegación / búsqueda',
  performance: 'Rendimiento',
  runtime: 'Monitoreo',
}

/** Resolve durable Team names to stable KIRA personas; model ids never become visible identities. */
export function teamIdentityOf(name: string, id: string): TeamIdentity {
  const key = slug(name)
  const friend = finixFriendName(name)
  if (friend !== undefined) return { name: friend.name, role: friend.role, kind: ({ finix: 'kira', lulu: 'aurora', timo: 'atlas', nubi: 'nova', milo: 'prisma', pipa: 'argo' } as const)[friend.id] }
  if (key === 'lead' || key === 'kira') return { name: 'Kira', role: 'Coordinación', kind: 'kira' }
  if (key === 'la-forja' || key === 'forja') return { name: 'La Forja', role: 'Programación', kind: 'atlas' }
  if (key === 'aegis') return { name: 'Aegis', role: 'Calidad / revisión', kind: 'zenith' }
  const roster = KIRA_ROSTER.find(agent => slug(agent.name) === key || slug(agent.kind) === key)
  if (roster !== undefined) {
    return {
      name: roster.name,
      role: roster.kind === 'argo' ? 'Verificación' : SKILL_ROLE[roster.skills[0] ?? 'general'] ?? 'Equipo Kira',
      kind: roster.kind,
    }
  }
  const stable = kiraTeamSpecialistOf(name === id || name.trim() === '' ? id : name)
  const kind = stable.kind
  return {
    name: name !== id && name.trim() !== '' && !/^(gpt|claude|gemini|deepseek|luna|sol|terra|mock)[-\d]/u.test(key) ? name : stable.name,
    role: SKILL_ROLE[stable.skills[0] ?? 'general'] ?? 'Equipo Kira',
    kind,
  }
}

const PURPOSE_LABEL: Readonly<Record<NonNullable<KiraTeamMessageChatData['purpose']>, string>> = {
  assignment: 'Asignación',
  question: 'Pregunta',
  blocker: 'Bloqueo',
  result: 'Resultado',
  review: 'Revisión',
  decision: 'Decisión',
  update: 'Actualización',
}

const STATUS_FALLBACK: Partial<Record<KiraTeamsKey, string>> = {
  'status.preparing': 'preparando',
  'status.running': 'trabajando',
  'status.waiting': 'en espera',
  'status.done': 'terminó',
  'status.failed': 'falló',
}

function assignmentStatusKey(status: string | undefined): KiraTeamsKey {
  switch (status?.toLocaleLowerCase()) {
    case 'working':
    case 'running':
    case 'active':
      return 'status.running'
    case 'waiting':
      return 'status.waiting'
    case 'done':
    case 'completed':
    case 'inactive':
    case 'idle':
      return 'status.done'
    case 'failed':
    case 'error':
      return 'status.failed'
    case 'provisioning':
    default:
      return 'status.preparing'
  }
}

function runningStatus(status: string | undefined): boolean {
  return status === 'working' || status === 'running' || status === 'active' || status === 'provisioning'
}

function textOf(content: readonly unknown[]): string {
  return content.flatMap((block) => {
    if (typeof block !== 'object' || block === null || Array.isArray(block)) return []
    const value = block as { type?: unknown; text?: unknown }
    return value.type === 'text' && typeof value.text === 'string' ? [value.text] : []
  }).join('\n')
}

/** Render one actual Agent Teams peer message inside Phoenix's existing chat column. */
type KiraTeamMessageViewProps = PropsRuntime<'conversation.chat.node', 'kira-team-message'> & Partial<PropsLocale<typeof NS>>

export const KiraTeamMessageView = memo(function KiraTeamMessageView({
  node, t, useProjection, messageActions,
}: KiraTeamMessageViewProps) {
  const data: KiraTeamMessageChatData = node.data
  const displayNames = useLivingTeamNames()
  const finix = useFinixAvatarStyle()
  const participants = useProjection('teamChatParticipants') ?? {}
  const identityFor = (name: string, id: string): TeamIdentity => {
    const base = teamIdentityOf(name, id)
    const participant = participants[id]
    return participant === undefined ? base : {
      ...base, name: participant.name,
      kind: KIRA_ROSTER.find(persona => persona.kind === participant.avatar)?.kind ?? base.kind,
    }
  }
  const identity = identityFor(data.senderName, data.senderId)
  const avatar = data.senderKind === 'kira' ? 'kira'
    : KIRA_ROSTER.find(persona => persona.kind === data.avatar)?.kind ?? identity.kind
  const senderBase = data.senderKind === 'user' ? { name: t?.('chat.user') ?? 'User', role: t?.('chat.userRole') ?? 'Team collaborator', kind: 'aurora' as const } : { ...identity, name: data.senderKind === 'kira' ? 'Kira'
    : participants[data.senderId]?.name ?? (data.missionId === undefined ? identity.name : data.senderName), kind: data.senderKind === 'kira' ? 'kira' : avatar }
  const sender = data.senderKind === 'user' ? senderBase
    : { ...senderBase, name: ['Lulú','Timo','Nubi','Milo','Pipa'].includes(senderBase.name) ? senderBase.name : teamVisibleName(displayNames, senderBase.kind, senderBase.name) }
  // Durable metadata wins over guessing audience from the message prose.
  // Genuine child speech addresses the owning Lead, even in older snapshots.
  const targetName = data.targetName
    ?? (data.missionId !== undefined && data.targetId === data.missionId
      && data.senderKind === 'agent' ? 'Kira' : participants[data.targetId]?.name)
  const targetBase = targetName === undefined ? undefined : identityFor(targetName, data.targetId)
  const target = targetBase === undefined ? undefined
    : { ...targetBase, name: teamVisibleName(displayNames, targetBase.kind, targetBase.name) }
  // Direct child replies to a human question carry replyTo without an agent target.
  // Never label them "Equipo interno"; all other directed peer speech stays internal.
  const audience = data.senderKind === 'user'
    || (data.senderKind === 'agent' && data.replyTo !== undefined && data.targetId === '')
    ? 'user' : 'internal'
  const senderStatus = participants[data.senderId]?.status
  const targetStatus = data.purpose === 'assignment'
    ? participants[data.targetId]?.status
    : undefined
  // An assignment is a past utterance, not a dashboard. Never append today's
  // 'terminó' or 'falló' to what Kira said at assignment time.
  const targetStatusKey = data.purpose === 'assignment' && target !== undefined
    && (runningStatus(targetStatus) || targetStatus === 'waiting')
    ? assignmentStatusKey(targetStatus)
    : undefined
  const text = textOf(data.content)
  // Defensive render guard for cached chat snapshots created by older hosts.
  // The new Host no longer publishes telemetry as speech; genuine agent
  // messages continue to render with the same avatar and actions.
  const isToolActivity = data.senderKind === 'agent'
    && data.messageId.startsWith(data.senderId + ':activity:')
  if (isToolActivity || text.trim() === '') return null

  return (
    <div
      className={css.row}
      data-kira-team-message={data.messageId}
      data-team-sender-id={data.senderId}
      data-team-sender-kind={data.senderKind}
      data-team-audience={audience}
    >
      <div className={css.avatar}>
        {data.senderKind === 'user' ? <span aria-label="User">👤</span> : <ModelActivityAvatar
          kind={sender.kind}
          model={data.senderKind === 'agent' ? participants[data.senderId]?.model : undefined}
          modelProvider={data.senderKind === 'agent' ? participants[data.senderId]?.modelProvider : undefined}
          activity={undefined}
          running={data.senderKind === 'agent' && runningStatus(senderStatus)}
          pending={data.senderKind === 'agent' && senderStatus === 'provisioning'}
          ready={senderStatus !== 'provisioning' && !runningStatus(senderStatus)}
          emotion={data.purpose === 'blocker' ? 'concerned'
            : data.purpose === 'result' ? 'happy'
              : data.purpose === 'review' ? 'focused' : undefined}
          variant="card"
          showEngineBadge={false}
        />}
      </div>
      <div className={css.column}>
        <div className={data.senderKind === 'user' ? undefined : css.card}>
          <div className={css.meta}>
            <strong>{finix && data.senderKind === 'kira' ? 'Finix' : sender.name}</strong>
            {data.senderKind !== 'user' && <ModelEngineBadge
              model={participants[data.senderId]?.model}
              provider={participants[data.senderId]?.modelProvider}
              placement="header"
            />}
            <span className={css.role} title={sender.role}>{(data.role ?? participants[data.senderId]?.role) === undefined ? sender.role
              : t?.((data.role ?? participants[data.senderId]?.role) as import('./locales.ts').KiraTeamsKey) ?? sender.role}</span>
            {data.purpose !== undefined && !['update', 'assignment', 'result'].includes(data.purpose) && (
              <span className={css.purpose} data-purpose={data.purpose}>{PURPOSE_LABEL[data.purpose]}</span>
            )}
            {data.senderKind !== 'user' && (
              <span className={css.audience} data-team-audience={audience}>
                {audience === 'user'
                  ? t?.('chat.forYou') ?? 'Para ti'
                  : t?.('chat.internal') ?? 'Equipo interno'}
              </span>
            )}
            {target !== undefined && (
              <span className={css.target} data-team-recipient={data.targetId}>
                {t?.('chat.forRecipient', { name: target.name }) ?? `Para ${target.name}`}
              </span>
            )}
            {targetStatusKey !== undefined && (
              <span
                className={css.assignmentStatus}
                data-team-target-status={targetStatus ?? 'provisioning'}
                role="status"
              >
                {finix && target && target.kind !== 'kira' && runningStatus(targetStatus) && targetStatus !== 'provisioning' ? (
                  <span className={css.handoff} aria-hidden="true">
                    <span>✉</span>
                    <FinixFriend id={friendFor(target.kind)} state="work" />
                  </span>
                ) : <span className={css.statusDot} aria-hidden="true" />}
                {t?.(targetStatusKey) ?? STATUS_FALLBACK[targetStatusKey] ?? targetStatusKey}
              </span>
            )}
          </div>
          {data.pendingDelivery === true && <span role="status">{t?.('chat.pendingDelivery') ?? 'Delivery pending; retry on reconnect'}</span>}
          {data.replyQuote !== undefined && (
            <blockquote className={css.replyQuote}>
              <MarkdownText text={formatTeamMarkdown(data.replyQuote)} />
            </blockquote>
          )}
          <div className={css.bubble}>
            <MarkdownText text={formatTeamMarkdown(text)} />
          </div>
        </div>
        {messageActions !== undefined && <div className={css.messageActions}>{messageActions}</div>}
      </div>
    </div>
  )
})
