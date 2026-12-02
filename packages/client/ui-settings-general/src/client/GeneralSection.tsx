/** The General section: one column rendering feature-owned item contributions. */
import type { PropsRenderSlots, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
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

/** Settings entry for the actual host-backed task center. */
export function TaskSettingsSection({ close }: PropsRuntime<'settings.section'>) {
  return (
    <div className={css.section}>
      <h3>Tareas y automatizaciones</h3>
      <p>Programa y supervisa trabajos persistentes de PHOENIX desde el chat o el centro de tareas.</p>
      <h4>Motor de ejecución</h4>
      <p>El Host debe permanecer activo para ejecutar trabajos a tiempo. Al reiniciar, el motor recupera pendientes según su política de recuperación.</p>
      <h4>Skill de tareas</h4>
      <p>Las herramientas phoenix_task_create, phoenix_task_list, phoenix_task_pause, phoenix_task_resume, phoenix_task_cancel, phoenix_task_update, phoenix_task_run_now y phoenix_watch_create comparten el registro persistente del Host cuando el perfil del modelo las ofrece.</p>
      <h4>Recuperación y ejecución</h4>
      <p>En cada tarea puedes elegir recuperar la última ejecución, recuperar todas por lotes u omitir las antiguas. Ejecutar ahora adelanta la próxima ocurrencia y recalcula su recurrencia; el historial confirma el resultado real.</p>
      <h4>Permisos y entrega</h4>
      <p>Las tareas no conceden permisos adicionales. La entrega por correo requiere un destinatario y un conector autorizado; las acciones externas conservan sus controles de autorización.</p>
      <button type="button" onClick={() => {
        close()
        window.dispatchEvent(new CustomEvent('phoenix:open-task-center', { detail: 'general' }))
      }}>Administrar mis tareas</button>
    </div>
  )
}
