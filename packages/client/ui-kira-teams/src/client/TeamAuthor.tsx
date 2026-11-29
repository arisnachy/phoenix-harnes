import { useFinixAvatarStyle } from './FinixFriends.tsx'
/** Identity header for Kira's ordinary assistant output. */
import type { PropsLocale } from '@phoenix-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { ModelActivityAvatar, ModelEngineBadge } from './ModelActivityAvatar.tsx'
import css from './TeamChatMessage.module.css'
import { useLivingTeamNames, teamVisibleName } from './team-customization-react.ts'
export function TeamAuthor({ t, provenance }: PropsLocale<typeof NS> & {
  provenance?: { provider: string; model: string }
}) {
  const names = useLivingTeamNames()
  const finix = useFinixAvatarStyle()
  return <div className={css.meta} data-team-author="kira">
    <span className={css.avatar}
      {...provenance === undefined ? {} : {
        'data-kira-model': provenance.model,
        title: `${provenance.provider} · ${provenance.model}`,
      }}>
      <ModelActivityAvatar kind="kira" activity={undefined} running={false} pending={false} ready
        model={provenance?.model} modelProvider={provenance?.provider}
        showEngineBadge={false} variant="card" />
    </span>
    <strong title={t('skill.orchestration')}>{finix ? 'Finix' : teamVisibleName(names, 'kira', 'Kira')}</strong>
    <ModelEngineBadge model={provenance?.model} provider={provenance?.provider} placement="header" />
    <span className={css.role}>{t('skill.orchestration')}</span>
    <span className={css.audience} data-team-audience="user">{t('chat.forYou')}</span>
  </div>
}
