/** Top-level Settings page for Phoenix identity and the private user profile. */

import { useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
import type { UserProfileRowFace } from './profile-controller.ts'
import type { AssistantGender, UserAddressMode } from './types.ts'
import type { AvatarArtStyle } from './avatar-codex.ts'
import { AvatarPanel, UserAvatar } from './UserAvatar.tsx'
import { deleteAvatar } from './avatar-store.ts'
import css from './UserProfileRow.module.css'
import type {} from '@phoenix-ai/dsh-client-ui-settings/client'

/** Props synthesized by the top-level Settings section slot. */
export type UserProfileRowProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.profile'>
  & InjectFace<UserProfileRowFace & { transformAvatar: (photo: Blob, style?: AvatarArtStyle) => Promise<Blob> }>

const CONSENT_FIELDS = [
  ['dateOfBirth', 'consentAge'],
  ['gender', 'consentGender'],
  ['pronouns', 'consentPronouns'],
  ['tone', 'consentTone'],
  ['family', 'consentFamily'],
  ['moments', 'consentMoments'],
] as const

/**
 * Render Phoenix identity, learned preference provenance, and private context controls.
 * @param props - Localized profile data, avatar capability, and actions supplied by Settings.
 * @returns The profile settings section, or nothing before the settings are available.
 */
export function UserProfileRow(props: UserProfileRowProps) {
  const [tab, setTab] = useState<'personal' | 'assistant' | 'avatar' | 'moments' | 'privacy'>('personal')
  const [confirmClear, setConfirmClear] = useState(false)
  const state = props.useUserProfile(snapshot => snapshot)
  const t = props.t
  if (!state.available) return null
  const disabled = !state.writable || state.saving
  const desktopApp = typeof window === 'undefined'
    ? undefined
    : (window as Window & { phoenixDesktop?: { app?: { logout?: () => void } } }).phoenixDesktop?.app
  const field = (key: keyof typeof state) => state[key] as { text: string; invalid: boolean }
  const nameAuthorized = state.consent.preferredName && state.preferredName.text.trim() !== ''
  const titleAuthorized = state.consent.professionalTitle && state.professionalTitle.text.trim() !== ''
  const addressStatus = state.addressingMode === 'none'
    ? t('addressStatusDisabled')
    : state.addressingMode === 'name'
      ? t(nameAuthorized ? 'addressStatusNameReady' : 'addressStatusNameMissing')
      : state.addressingMode === 'title'
        ? t(titleAuthorized ? 'addressStatusTitleReady' : 'addressStatusTitleMissing')
        : nameAuthorized || titleAuthorized ? t('addressStatusAutoReady') : t('addressStatusAutoMissing')
  const sourceKey = state.assistantGenderSource === 'manual'
    ? 'assistantGenderManual'
    : state.assistantGenderSource === 'inferred'
      ? 'assistantGenderInferred'
      : 'assistantGenderAutomatic'

  return (
    <section className={css.section}>
      <header className={css.sectionHeader}>
        <h2 className={css.heading}>{t('title')}</h2>
        <p className={css.description}>{t('description')}</p>
        {state.dirty ? <span className={css.unsaved}>{t('unsaved')}</span> : null}
      </header>

      <div className={css.identity}>
        <UserAvatar size={64} />
        <div className={css.identityText}>
          <strong>{state.preferredName.text || t('aboutYouSection')}</strong>
          <span>{state.profession.text || t('description')}</span>
        </div>
        <button type="button" className={css.secondary} onClick={() => { setTab('avatar') }}>{t('editAvatar')}</button>
      </div>
      <nav className={css.tabs} aria-label={t('title')}>
        {([['personal', 'personalTab', '○'], ['assistant', 'assistantTab', '✧'], ['avatar', 'avatarTab', '▧'], ['moments', 'momentsTab', '▦'], ['privacy', 'privacyTab', '◇']] as const).map(([id, label, icon]) => (
          <button key={id} type="button" className={css.tab} aria-pressed={tab === id} onClick={() => { setTab(id) }}><span aria-hidden="true">{icon}</span> {t(label)}</button>
        ))}
      </nav>
      {!state.writable ? <p className={css.notice}>{t('readOnly')}</p> : null}
      <p className={css.notice}>{t('profileUseNotice')}</p>

      <div className={css.panel} hidden={tab !== 'assistant'}>
        <div className={css.group}>
          <h3 className={css.groupTitle}>{t('assistantSection')}</h3>
          <p className={css.hint}>{t('assistantSectionHint')}</p>
          <ProfileInput id="profile-assistant-name" label={t('assistantName')} hint={t('assistantNameHint')} value={field('assistantName').text} invalid={field('assistantName').invalid} disabled={disabled} onChange={(value) => { props.edit('assistantName', value) }} />
          <label className={css.label} htmlFor="profile-assistant-gender">{t('assistantGender')}</label>
          <select id="profile-assistant-gender" className={css.input} value={state.assistantGender} disabled={disabled} onChange={(event) => { props.setAssistantGender(event.target.value as AssistantGender) }}>
            <option value="feminine">{t('assistantGenderFeminine')}</option>
            <option value="masculine">{t('assistantGenderMasculine')}</option>
            <option value="neutral">{t('assistantGenderNeutral')}</option>
          </select>
          <p className={css.hint}>{t('assistantGenderHint')}</p>
          <div className={css.preferenceMeta}>
            <span className={css.source}>{t(sourceKey)}</span>
            {state.assistantGenderSource !== 'auto' ? (
              <button type="button" className={css.linkButton} disabled={disabled} onClick={props.setAssistantGenderAutomatic}>
                {t('assistantGenderUseAutomatic')}
              </button>
            ) : null}
          </div>
          <ProfileInput id="profile-tone" label={t('tone')} hint={t('toneHint')} value={field('tone').text} invalid={field('tone').invalid} disabled={disabled} onChange={(value) => { props.edit('tone', value) }} />
        </div>
      </div>

      <div className={css.panel} hidden={tab !== 'avatar'}><AvatarPanel transformAvatar={props.transformAvatar} /></div>

      <div className={css.panel} hidden={tab !== 'personal'}>
        <div className={css.group}>
          <h3 className={css.groupTitle}>{t('aboutYouSection')}</h3>
          <ProfileInput id="profile-preferred-name" label={t('preferredName')} hint={t('preferredNameHint')} value={field('preferredName').text} invalid={field('preferredName').invalid} disabled={disabled} onChange={(value) => { props.edit('preferredName', value) }} />
          <ProfileInput id="profile-profession" label={t('profession')} hint={t('professionHint')} value={field('profession').text} invalid={field('profession').invalid} disabled={disabled} onChange={(value) => { props.edit('profession', value) }} />
          <ProfileInput id="profile-professional-title" label={t('professionalTitle')} hint={t('professionalTitleHint')} value={field('professionalTitle').text} invalid={field('professionalTitle').invalid} disabled={disabled} onChange={(value) => { props.edit('professionalTitle', value) }} />
          <label className={css.label} htmlFor="profile-addressing-mode">{t('addressingMode')}</label>
          <select id="profile-addressing-mode" className={css.input} value={state.addressingMode} disabled={disabled} onChange={(event) => { props.setAddressingMode(event.target.value as UserAddressMode) }}>
            <option value="automatic">{t('addressingModeAutomatic')}</option>
            <option value="name">{t('addressingModeName')}</option>
            <option value="title">{t('addressingModeTitle')}</option>
            <option value="none">{t('addressingModeNone')}</option>
          </select>
          <p className={css.hint}>{t('addressingModeHint')}</p>
          <p className={css.hint} role="status">{addressStatus}</p>
          <ProfileInput id="profile-date-of-birth" label={t('dateOfBirth')} hint={t('dateOfBirthHint')} value={field('dateOfBirth').text} invalid={field('dateOfBirth').invalid} disabled={disabled} type="date" onChange={(value) => { props.edit('dateOfBirth', value) }} />
          <ProfileInput id="profile-gender" label={t('gender')} hint={t('genderHint')} value={field('gender').text} invalid={field('gender').invalid} disabled={disabled} onChange={(value) => { props.edit('gender', value) }} />
          <ProfileInput id="profile-pronouns" label={t('pronouns')} hint={t('pronounsHint')} value={field('pronouns').text} invalid={field('pronouns').invalid} disabled={disabled} onChange={(value) => { props.edit('pronouns', value) }} />

          <details className={css.details}>
            <summary>{t('family')}</summary>
            <div className={css.structured}>
              {state.family.text.split('\n').filter(line => line !== '').map((line, index, rows) => {
                const [relationship = '', ...names] = line.split('|')
                const change = (relation: string, name: string) => {
                  props.edit('family', rows.map((entry, i) => i === index ? relation + ' | ' + name : entry).join('\n'))
                }
                return <div className={css.entry} key={index}>
                  <input className={css.input} aria-label={t('relationship')} value={relationship.replace(/ $/, '')} disabled={disabled} onChange={(event) => { change(event.currentTarget.value, names.join('|').trim()) }} />
                  <input className={css.input} aria-label={t('personName')} value={names.join('|').replace(/^ /, '')} disabled={disabled} onChange={(event) => { change(relationship.trim(), event.currentTarget.value) }} />
                  <button className={css.secondary} type="button" disabled={disabled} onClick={() => { props.edit('family', rows.filter((_, i) => i !== index).join('\n')) }}>{t('removeEntry')}</button>
                </div>
              })}
              <button className={css.secondary} type="button" disabled={disabled} onClick={() => { props.edit('family', [state.family.text, t('newRelationship')].filter(Boolean).join('\n')) }}>{t('addPerson')}</button>
              {state.family.invalid ? <p className={css.error}>{t('invalid')}</p> : null}
            </div>
          </details>
        </div>
      </div>

      <div className={css.panel} hidden={tab !== 'moments'}>
        <div className={css.group}>
          <h3 className={css.groupTitle}>{t('momentsSection')}</h3>
          <p className={css.hint}>{t('momentsHint')}</p>
          <ProfileInput id="profile-country" label={t('countryCode')} hint={t('countryHint')} value={state.countryCode.text} invalid={state.countryCode.invalid} disabled={disabled} onChange={(value) => { props.edit('countryCode', value.toUpperCase()) }} />
          <ProfileInput id="profile-moments-zone" label={t('momentsZone')} hint={t('momentsZoneHint')} value={state.momentsTimeZone.text} invalid={state.momentsTimeZone.invalid} disabled={disabled} onChange={(value) => { props.edit('momentsTimeZone', value) }} />
          <h4 className={css.groupTitle}>{t('specialDates')}</h4>
          <div className={css.structured}>
            {state.specialDates.text.split('\n').filter(line => line !== '').map((line, index, rows) => {
              const [rawDate = '', rawLabel = '', rawSolemn] = line.split('|')
              const date = rawDate.trim()
              const label = rawLabel.replace(/^ /, '')
              const solemn = rawSolemn?.trim()
              const annual = /^\d{2}-\d{2}$/.test(date)
              const change = (nextDate: string, nextLabel: string, nextSolemn: boolean) => {
                props.edit('specialDates', rows.map((entry, i) => i === index ? nextDate + ' | ' + nextLabel + (nextSolemn ? ' | solemn' : '') : entry).join('\n'))
              }
              return <div className={css.dateEntry} key={index}>
                <input className={css.input} aria-label={t('occasionName')} value={label} disabled={disabled} onChange={(event) => { change(date, event.currentTarget.value, solemn === 'solemn') }} />
                <div className={css.entry}>
                  <input type="date" className={css.input} aria-label={t('occasionDate')} value={annual ? '2000-' + date : date} disabled={disabled} onChange={(event) => { change(annual ? event.currentTarget.value.slice(5) : event.currentTarget.value, label, solemn === 'solemn') }} />
                  <button type="button" className={css.secondary} disabled={disabled} onClick={() => { props.edit('specialDates', rows.filter((_, i) => i !== index).join('\n')) }}>{t('removeEntry')}</button>
                </div>
                <label className={css.check}><input type="checkbox" checked={annual} disabled={disabled} onChange={(event) => { change(event.currentTarget.checked ? date.slice(-5) : '2000-' + date, label, solemn === 'solemn') }} />{t('repeatAnnual')}</label>
                <label className={css.check}><input type="checkbox" checked={solemn === 'solemn'} disabled={disabled} onChange={(event) => { change(date, label, event.currentTarget.checked) }} />{t('solemnOccasion')}</label>
              </div>
            })}
            <button className={css.secondary} type="button" disabled={disabled} onClick={() => { props.edit('specialDates', [state.specialDates.text, '01-01 | ' + t('newOccasion')].filter(Boolean).join('\n')) }}>{t('addOccasion')}</button>
            {state.specialDates.invalid ? <p className={css.error}>{t('invalid')}</p> : null}
          </div>
        </div>

      </div>
      <div className={css.panel} hidden={tab !== 'privacy'}>
        <div className={css.group}>
          <h3 className={css.groupTitle}>{t('contextSection')}</h3>
          <p className={css.privacy}>{t('localPrivacy')}</p>
          <p className={css.privacy}>{t('legacyPrivacy')}</p>
          <button type="button" className={css.secondary} disabled={disabled} onClick={() => {
            for (const [fieldName] of CONSENT_FIELDS) {
              props.setConsent(fieldName, fieldName === 'moments'
                ? [state.countryCode.text, state.momentsTimeZone.text, state.specialDates.text].some(value => value.trim() !== '')
                : state[fieldName].text.trim() !== '')
            }
            props.setConsent('preferredName', state.preferredName.text.trim() !== '')
            props.setConsent('profession', state.profession.text.trim() !== '')
            props.setConsent('professionalTitle', state.professionalTitle.text.trim() !== '')
          }}>{t('useSavedProfile')}</button>
        </div>
        <div className={css.group}>
          <button type="button" className={css.danger} disabled={disabled} onClick={() => { setConfirmClear(true) }}>{t('clear')}</button>
          {confirmClear ? <div className={css.confirm} role="alertdialog" aria-label={t('clear')}>
            <p>{t('clearConfirm')}</p>
            <div className={css.actions}>
              <button type="button" className={css.secondary} onClick={() => { setConfirmClear(false) }}>{t('cancel')}</button>
              <button type="button" className={css.danger} disabled={disabled} onClick={() => { setConfirmClear(false); props.clear(deleteAvatar) }}>{t('confirm')}</button>
            </div>
          </div> : null}
        </div>
        {desktopApp?.logout !== undefined ? (
          <div className={css.group}>
            <h3 className={css.groupTitle}>{t('desktopSection')}</h3>
            <p className={css.hint}>{t('desktopLogoutHint')}</p>
            <div className={css.actions}>
              <button type="button" className={css.danger} onClick={() => { desktopApp.logout?.() }}>{t('desktopLogout')}</button>
            </div>
          </div>
        ) : null}

      </div>
      {state.failed ? <p className={css.error} role="status">{t('saveFailed')}</p> : null}
      <div className={`${css.actions} ${css.footer}`}>
        <button type="button" className={css.secondary} disabled={!state.dirty || disabled} onClick={props.discard}>{t('discard')}</button>
        <button type="button" className={css.primary} disabled={!state.dirty || state.invalid || disabled} onClick={props.save}>{t(state.saving ? 'saving' : 'save')}</button>
        {state.saved ? <span className={css.saved} role="status" aria-live="polite">✓ {t('saved')}</span> : null}
      </div>
    </section>
  )
}

function ProfileInput(props: {
  id: string
  label: string
  hint: string
  value: string
  invalid: boolean
  disabled: boolean
  type?: 'text' | 'date'
  onChange: (value: string) => void
}) {
  return (
    <div className={css.field}>
      <label className={css.label} htmlFor={props.id}>{props.label}</label>
      <input id={props.id} className={props.invalid ? css.inputInvalid : css.input} type={props.type ?? 'text'} value={props.value} disabled={props.disabled} onChange={(event) => { props.onChange(event.target.value) }} />
      <p className={props.invalid ? css.error : css.hint}>{props.hint}</p>
    </div>
  )
}
