
/** Shared, browser-safe presentation of the resident's aggregate receipt. */
export type FinixResidentPresentation = {
  readonly summary: string
  readonly title: string
  readonly detail: string
  readonly tools: number
  readonly capabilities: number
  readonly inventoryState: 'normal' | 'partial' | 'reduced'
  readonly initiative?: string
  readonly revision?: string
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
}
const actions = {
  diagnose: 'Investigar tareas fallidas',
  resources: 'Revisar recursos del equipo',
  'review-due': 'Revisar el planificador',
  verify: 'Verificar capacidades declaradas',
  observe: 'Continuar observando',
}

/** Render only recognized metrics; invalid data never becomes raw JSON in the UI.
 * @param summary - Host-owned bounded observation string.
 * @returns Display text, aggregate metrics and an optional material initiative.
 */
export function presentFinixResidentObservation(summary: string): FinixResidentPresentation | undefined {
  try {
    const v: unknown = JSON.parse(summary)
    if (!record(v) || v.identity !== 'finix') return undefined
    const { tools, capabilities, degraded, failed, repeated, due, running, memory, next } = v
    if (!count(tools) || !count(capabilities) || !count(degraded) || !count(failed)
      || !count(repeated) || !count(due) || !count(running)
      || (memory !== 'normal' && memory !== 'pressure' && memory !== 'unknown')
      || typeof next !== 'string' || !Object.hasOwn(actions, next)) return undefined
    let inventoryState: FinixResidentPresentation['inventoryState'] = 'normal'
    let inventoryDetail = ''
    let initiative: string | undefined
    let revision: string | undefined
    const inventory = v.inventory
    if (record(inventory) && count(inventory.baselineTools) && count(inventory.baselineCapabilities)
      && (inventory.state === 'partial' || inventory.state === 'reduced')
      && inventory.consecutive === (inventory.state === 'partial' ? 1 : 2)
      && typeof inventory.since === 'string' && Number.isFinite(Date.parse(inventory.since))
      && new Date(inventory.since).toISOString() === inventory.since
      && ((inventory.baselineTools - tools >= 16 && tools * 4 <= inventory.baselineTools * 3)
        || (inventory.baselineCapabilities - capabilities >= 16 && capabilities * 4 <= inventory.baselineCapabilities * 3))) {
      inventoryState = inventory.state
      const counts = `herramientas de ${inventory.baselineTools} a ${tools}; capacidades de ${inventory.baselineCapabilities} a ${capabilities}.`
      inventoryDetail = inventory.state === 'partial'
        ? `Inventario parcial, pendiente de confirmación: ${counts} Puede ser parte del arranque.`
        : `Inventario reducido: ${counts} Puede ser un cambio de configuración; conviene verificarlo.`
      if (inventory.state === 'reduced' && inventory.review === true && next === 'verify') {
        initiative = inventoryDetail
        revision = `inventory:${inventory.since}:${inventory.baselineTools}:${inventory.baselineCapabilities}`
      }
    }
    if (initiative === undefined) {
      switch (next) {
        case 'diagnose': if (failed > 0) initiative = `Detecté ${failed} tareas con fallos recientes. Revisemos su causa.`; break
        case 'resources': if (memory === 'pressure') initiative = 'Detecté presión de memoria. Propongo revisar los recursos del equipo.'; break
        case 'review-due': if (due > 0) initiative = `Hay ${due} tareas vencidas. Propongo revisar el planificador.`; break
        case 'verify': if (degraded > 0) initiative = `Detecté ${degraded} capacidades degradadas. Propongo verificarlas.`; break
      }
    }
    const action = inventoryState === 'reduced' && revision !== undefined && next === 'verify'
      ? 'Comprobar el inventario' : actions[next as keyof typeof actions]
    const memoryLabel = memory === 'normal' ? 'normal' : memory === 'pressure' ? 'bajo presión' : 'desconocida'
    const detail = `Memoria: ${memoryLabel}. Fallos recientes: ${failed} (${repeated} repetidos); vencidas: ${due}; en ejecución: ${running}. Próxima iniciativa propuesta: ${action}.`
    const cardInventory = inventoryDetail.replace(/^Inventario parcial, pendiente de confirmación: /u, 'Pendiente de confirmación. ')
      .replace(/^Inventario reducido: /u, '')
    return {
      title: inventoryState === 'partial' ? 'Inventario parcial' : inventoryState === 'reduced' ? 'Inventario reducido' : 'Última supervisión',
      detail: cardInventory === '' ? detail : cardInventory.charAt(0).toUpperCase() + cardInventory.slice(1) + ' ' + detail,
      summary: `Observación del sistema: ${tools} herramientas registradas, ${capabilities} capacidades declaradas, ${degraded} degradadas. ${inventoryDetail === '' ? '' : inventoryDetail + ' '}${detail}`,
      tools, capabilities, inventoryState,
      ...(initiative === undefined ? {} : { initiative }), ...(revision === undefined ? {} : { revision }),
    }
  } catch { return undefined }
}
