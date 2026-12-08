import { useEffect, useState } from 'react'
import { createTeamPortrait, suggestTeamNames, type LivingTeamRpc } from './team-avatar-rpc.ts'
import { DEFAULT_TEAM_NAMES, LIVING_TEAM_KINDS, normalizeTeamName, normalizeTeamPortrait, readStudioTeams, saveStudioTeam, applyStudioAppearance, type StudioTeam, type StudioMember, type LivingTeamKind } from './team-customization.ts'
import { FinixFriend, friendFor, type FriendId } from './FinixFriends.tsx'
import css from './KiraTeamDirectory.module.css'

const DEFAULT_MEMBERS: readonly (StudioMember & { mascot: FriendId })[] = [
  { kind: 'kira', name: 'Finix', specialty: 'Coordinación', mascot: 'finix' },
  { kind: 'nova', name: 'Lulú', specialty: 'Investigación', mascot: 'lulu' },
  { kind: 'atlas', name: 'Timo', specialty: 'Programación', mascot: 'timo' },
  { kind: 'quasar', name: 'Nubi', specialty: 'Razonamiento', mascot: 'nubi' },
  { kind: 'vega', name: 'Milo', specialty: 'Creatividad', mascot: 'milo' },
  { kind: 'argo', name: 'Pipa', specialty: 'Verificación', mascot: 'pipa' },
]

const THEMES: readonly StudioTeam[] = [
  {
    'title': 'Avengers Team',
    'direction': 'Avengers, recognizable comic superhero costumes, cohesive illustrated portraits',
    'members': [
      {
        'kind': 'kira',
        'name': 'Capitán América',
        'specialty': 'Liderazgo',
      },
      {
        'kind': 'atlas',
        'name': 'Iron Man',
        'specialty': 'Ingeniería',
      },
      {
        'kind': 'vortice',
        'name': 'Thor',
        'specialty': 'Ejecución',
      },
      {
        'kind': 'quasar',
        'name': 'Hulk',
        'specialty': 'Ciencia',
      },
      {
        'kind': 'cobalto',
        'name': 'Black Widow',
        'specialty': 'Seguridad',
      },
      {
        'kind': 'argo',
        'name': 'Hawkeye',
        'specialty': 'Verificación',
      },
    ],
    'themed': true,
  },
  {
    'title': 'Simpsons Team',
    'direction': 'The Simpsons, recognizable yellow cartoon characters, classic animated sitcom',
    'members': [
      {
        'kind': 'kira',
        'name': 'Homero',
        'specialty': 'Coordinación',
      },
      {
        'kind': 'nexo',
        'name': 'Marge',
        'specialty': 'Organización',
      },
      {
        'kind': 'vega',
        'name': 'Bart',
        'specialty': 'Creatividad',
      },
      {
        'kind': 'nova',
        'name': 'Lisa',
        'specialty': 'Investigación',
      },
      {
        'kind': 'argo',
        'name': 'Maggie',
        'specialty': 'Observación',
      },
    ],
    'themed': true,
  },
  {
    'title': 'ThunderCats Team',
    'direction': 'Classic ThunderCats animated adventure, recognizable feline heroes, distinctive outfits and colors',
    'members': [
      {
        'kind': 'kira',
        'name': 'Lion-O',
        'specialty': 'Liderazgo',
      },
      {
        'kind': 'vortice',
        'name': 'Cheetara',
        'specialty': 'Exploración',
      },
      {
        'kind': 'quasar',
        'name': 'Tigro',
        'specialty': 'Planificación',
      },
      {
        'kind': 'atlas',
        'name': 'Pantro',
        'specialty': 'Ingeniería',
      },
      {
        'kind': 'vega',
        'name': 'Felino',
        'specialty': 'Creatividad',
      },
      {
        'kind': 'nova',
        'name': 'Felina',
        'specialty': 'Investigación',
      },
      {
        'kind': 'argo',
        'name': 'Snarf',
        'specialty': 'Verificación',
      },
    ],
    'themed': true,
  },
]

function StudioPortrait({ member, mascot }: { member: StudioMember; mascot: FriendId }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (member.portrait === undefined) { setUrl(undefined); return }
    const source = URL.createObjectURL(member.portrait)
    setUrl(source)
    return () => { URL.revokeObjectURL(source) }
  }, [member.portrait])
  return url === undefined ? <FinixFriend id={mascot} motion={false} /> : <img src={url} alt={member.name} />
}

/** Create and save user-owned visual team concepts using the existing authorized avatar RPC. */
export function TeamStudio({ rpc, onApply }: { rpc: LivingTeamRpc; onApply: () => void }) {
  const [title, setTitle] = useState('Mi equipo')
  const [themeMode, setThemeMode] = useState(false)
  const [direction, setDirection] = useState('Criaturas fantásticas elegantes, acabado cinematográfico, colores distintivos')
  const [members, setMembers] = useState<StudioMember[]>(() =>
    DEFAULT_MEMBERS.map(({ kind, name, specialty }) => ({ kind, name, specialty })))
  const [nextSlot, setNextSlot] = useState<LivingTeamKind>('aurora')
  const [saved, setSaved] = useState<StudioTeam[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void readStudioTeams().then((teams) => { if (alive) setSaved(teams) })
      .catch(() => { if (alive) setError('No se pudieron leer los equipos guardados.') })
    return () => { alive = false }
  }, [])
  const run = async (task: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError(''); setStatus('')
    try { await task() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No se pudo completar la operación.') }
    finally { setBusy(false) }
  }
  const names = async () => {
    const result = await suggestTeamNames(rpc, members.map(({ kind, name, specialty }) => ({ kind, name, specialty })),
      (themeMode ? title + ': ' + direction : direction).slice(0, 180), themeMode)
    const next = members.map((member) => {
      const proposed = result[member.kind]
      if (proposed === undefined) throw new Error('Falta un nombre propuesto.')
      const name = normalizeTeamName(proposed)
      return { kind: member.kind, specialty: member.specialty, name,
        ...(name === member.name && member.portrait !== undefined ? { portrait: member.portrait } : {}) }
    })
    if (new Set(next.map(member => member.name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())).size !== next.length) {
      throw new Error('La IA propuso nombres repetidos.')
    }
    setMembers(next); setStatus('Nombres propuestos. Puedes editarlos antes de guardar.')
  }
  const portraits = async () => {
    for (const [index, member] of members.entries()) {
      setStatus('Generando retrato ' + String(index + 1) + ' de ' + String(members.length))
      const image = await createTeamPortrait(rpc, { kind: member.kind, name: member.name, specialty: member.specialty,
        style: (themeMode ? title + ': ' + direction : direction).slice(0, 180), themed: themeMode })
      const portrait = await normalizeTeamPortrait(image)
      setMembers(previous => previous.map(row => row.kind === member.kind ? { ...row, portrait } : row))
    }
    setStatus('Retratos generados. Revisa el equipo antes de guardarlo.')
  }
  const snapshot = (): StudioTeam => ({
    title: normalizeTeamName(title), direction, themed: themeMode,
    members: members.map(member => ({ ...member, name: normalizeTeamName(member.name) })),
  })
  return (
    <section className={css.studio} aria-label="PHOENIX Team Studio">
      <div className={css.sectionHeading}><strong>Team Studio</strong><span>Equipos personalizados</span></div>
      <small>Diseña una colección visual de hasta 21 perfiles. Los roles y permisos de ejecución existentes no cambian.</small>
      <label>Plantilla temática
        <select value="" disabled={busy} onChange={(event) => {
          const theme = THEMES.find(item => item.title === event.currentTarget.value)
          if (theme === undefined) return
          setTitle(theme.title); setDirection(theme.direction)
          setMembers(theme.members.map(member => ({ ...member }))); setThemeMode(true)
          setStatus('Personajes cargados. Genera sus retratos o personaliza el equipo.'); setError('')
        }}>
          <option value="">Elige un universo o crea uno propio</option>
          {THEMES.map(theme => <option key={theme.title} value={theme.title}>{theme.title}</option>)}
        </select>
      </label>
      <label>Nombre del equipo
        <input value={title} maxLength={48} disabled={busy} onChange={(event) => { setTitle(event.currentTarget.value) }} />
      </label>
      <label>Describe la estética del equipo
        <textarea value={direction} maxLength={180} rows={3} disabled={busy}
          onChange={(event) => { setDirection(event.currentTarget.value) }} />
      </label>
      <label className={css.themeCheck}>
        <input type="checkbox" checked={themeMode} disabled={busy} onChange={(event) => { setThemeMode(event.currentTarget.checked) }} />
        Usar personajes y nombres del universo solicitado
      </label>
      <button type="button" disabled={busy} onClick={() => { void run(names) }}>
        {themeMode ? 'Proponer personajes del universo con IA' : 'Generar nombres originales con IA'}
      </button>
      <div className={css.studioGrid}>
        {members.map(member => <div key={member.kind} className={css.studioMember}>
          <StudioPortrait member={member} mascot={DEFAULT_MEMBERS.find(row => row.kind === member.kind)?.mascot ?? friendFor(member.kind)} />
          <input aria-label={'Nombre de ' + member.specialty} value={member.name} maxLength={48} disabled={busy} onChange={(event) => {
            const name = event.currentTarget.value
            setMembers(previous => previous.map(row => row.kind === member.kind ? { ...row, name } : row))
          }} />
          <input aria-label={'Especialidad visual de ' + member.name} value={member.specialty} maxLength={100} disabled={busy}
            onChange={(event) => {
              const specialty = event.currentTarget.value
              setMembers(previous => previous.map(row => row.kind === member.kind ? { ...row, specialty } : row))
            }} />
          {member.kind !== 'kira' && <button type="button" disabled={busy || members.length <= 2}
            onClick={() => { setMembers(previous => previous.filter(row => row.kind !== member.kind)) }}>Quitar</button>}
        </div>)}
      </div>
      {members.length < LIVING_TEAM_KINDS.length && <label>Añadir integrante
        <select value={members.some(member => member.kind === nextSlot) ? '' : nextSlot} disabled={busy} onChange={(event) => {
          const kind = LIVING_TEAM_KINDS.find(item => item === event.currentTarget.value)
          if (kind !== undefined) setNextSlot(kind)
        }}>
          <option value="">Selecciona perfil</option>
          {LIVING_TEAM_KINDS.filter(kind => !members.some(member => member.kind === kind))
            .map(kind => <option key={kind} value={kind}>{DEFAULT_TEAM_NAMES[kind]}</option>)}
        </select>
        <button type="button" disabled={busy || members.some(member => member.kind === nextSlot)} onClick={() => {
          setMembers(previous => [...previous, { kind: nextSlot, name: DEFAULT_TEAM_NAMES[nextSlot], specialty: 'Especialista' }])
        }}>Añadir perfil</button>
      </label>}
      <button type="button" disabled={busy} onClick={() => { void run(portraits) }}>Generar {members.length} retratos con Codex</button>
      <small>
        Esta acción solicita una imagen por integrante al proveedor autorizado y puede consumir cuota. No se ejecuta automáticamente.
      </small>
      <button type="button" disabled={busy} onClick={() => { void run(async () => {
        setSaved(await saveStudioTeam(snapshot())); setStatus('Equipo guardado en este dispositivo.')
      }) }}>Guardar equipo</button>
      <button type="button" disabled={busy} onClick={() => { void run(async () => {
        await applyStudioAppearance(snapshot()); setStatus('Apariencia aplicada a los perfiles existentes de Kira.'); onApply()
      }) }}>Aplicar nombres y retratos a Kira</button>
      <small>
        Aplicar sustituye los nombres y retratos generados de los perfiles correspondientes; no crea agentes ni cambia sus funciones.
      </small>
      {saved.length > 0 && <label>Equipos guardados
        <select value="" disabled={busy} onChange={(event) => {
          const selected = saved.find(team => team.title === event.currentTarget.value)
          if (selected === undefined) return
          setTitle(selected.title); setDirection(selected.direction); setMembers(selected.members)
          setThemeMode(selected.themed ?? false); setStatus('Equipo cargado.'); setError('')
        }}>
          <option value="">Selecciona una colección</option>
          {saved.map(team => <option key={team.title} value={team.title}>{team.title}</option>)}
        </select>
      </label>}
      {status !== '' && <small role="status">{status}</small>}
      {error !== '' && <small role="alert">{error}</small>}
    </section>
  )
}
