/** The General section: one column rendering feature-owned item contributions. */
import { useEffect, useState } from 'react'
import type { InjectFace, PropsRenderSlots, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
import css from './GeneralSection.module.css'

/** Full component props: section owner share plus item render share. */
export type GeneralSectionComponentProps =
  PropsRuntime<'settings.section'> & PropsRenderSlots<'settings.general.item'>

/**
 * Render the General section content column.
 * @param props - composed slot props (contract/slots.ts).
 * @returns the section element tree.
 */
export function GeneralSection({ renderSlot }: GeneralSectionComponentProps) {
  return (
    <div className={css.section}>
      {renderSlot('settings.general.item', {})}
    </div>
  )
}

type TaskSettings = { enabled: boolean; catchUpBatch: number }

/** Host-backed task policy actions. */
export interface TaskSettingsInjected {
  readSettings: () => Promise<TaskSettings>
  saveSettings: (settings: TaskSettings) => Promise<TaskSettings>
}

/** Settings entry for the actual host-backed task center.
 * @param props - Settings navigation and authenticated host policy actions.
 * @returns The operational task settings page.
 */
export function TaskSettingsSection({
  close, readSettings, saveSettings,
}: PropsRuntime<'settings.section'> & InjectFace<TaskSettingsInjected>) {
  const [settings, setSettings] = useState<TaskSettings>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    void readSettings().then((value) => { if (active) setSettings(value) }, (reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { active = false }
  }, [readSettings])
  const save = async (next: TaskSettings): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      setSettings(await saveSettings(next))
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={css.section}>
      <h3>Tareas y automatizaciones</h3>
      <p>Programa y supervisa trabajos persistentes de PHOENIX desde el chat o el centro de tareas.</p>
      <h4>Motor de ejecución</h4>
      {error && <p role="alert">{error}</p>}
      {settings === undefined ? <p>Estado del motor no confirmado.</p> : <>
        <label className={css.taskSetting}>
          <span>
            <strong>Ejecutar automatizaciones</strong>
            <small>
              Suspende nuevas ejecuciones ordinarias sin borrar tareas ni detener trabajos en curso.
              Los servicios internos siguen activos.
            </small>
          </span>
          <input
            type="checkbox" checked={settings.enabled} disabled={busy}
            onChange={(event) => { void save({ ...settings, enabled: event.target.checked }) }}
          />
        </label>
        <label className={css.taskSetting}>
          <span>
            <strong>Lote de recuperación</strong>
            <small>Máximo de ocurrencias antiguas por tarea en cada pasada, sujeto al límite del Host.</small>
          </span>
          <select
            value={settings.catchUpBatch} disabled={busy}
            onChange={(event) => { void save({ ...settings, catchUpBatch: Number(event.target.value) }) }}
          >
            {Array.from({ length: 32 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <div className={css.taskSetting}>
          <span>
            <strong>Concurrencia</strong>
            <small>El motor serializa trabajos para proteger memoria y evitar ejecuciones duplicadas.</small>
          </span>
          <span>1 tarea</span>
        </div>
      </>}
      <p>
        El Host debe permanecer activo para ejecutar trabajos a tiempo. Al reiniciar, el motor recupera pendientes según
        su política de recuperación.
      </p>
      <h4>Skill de tareas</h4>
      <p>
        Las herramientas phoenix_task_create, phoenix_task_list, phoenix_task_pause, phoenix_task_resume,
        phoenix_task_cancel, phoenix_task_update, phoenix_task_run_now y phoenix_watch_create comparten el registro
        persistente del Host cuando el perfil del modelo las ofrece.
      </p>
      <h4>Recuperación y ejecución</h4>
      <p>
        En cada tarea puedes elegir recuperar la última ejecución, recuperar todas por lotes u omitir las antiguas.
        Ejecutar ahora adelanta la próxima ocurrencia y recalcula su recurrencia; el historial confirma el resultado
        real.
      </p>
      <h4>Permisos y entrega</h4>
      <p>
        Las tareas no conceden permisos adicionales. La entrega por correo requiere un destinatario y un conector
        autorizado; las acciones externas conservan sus controles de autorización.
      </p>
      <button type="button" onClick={() => {
        close()
        window.dispatchEvent(new CustomEvent('phoenix:open-task-center', { detail: 'general' }))
      }}>Administrar mis tareas</button>
    </div>
  )
}
