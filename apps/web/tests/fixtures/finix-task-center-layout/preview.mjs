import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../../../packages/client/ui-theme/src/styles/base.css'
import '../../../../../packages/client/ui-theme/src/styles/design-platform.css'
import { TaskCenter } from '../../../../../packages/client/ui-sidebar/src/client/TaskCenter.tsx'

const base = { createdBy: 'user', delivery: 'work', initiative: true, executionPolicy: 'companion-local', recentHistory: [], nextRunAt: '2027-01-01T06:54:43Z' }
const items = [
  { ...base, id: 'qa-1', title: 'Evolución', status: 'scheduled', recurrence: { kind: 'interval', everyMs: 900_000 },
    nextExperiment: { title: 'Comparar rendimiento de herramientas', next: 'Comprobar tres operaciones con datos ficticios y registrar las diferencias.', state: 'pending', attempts: 1 } },
  { ...base, id: 'qa-2', title: 'Asistencia', status: 'scheduled', recurrence: { kind: 'interval', everyMs: 1_200_000 },
    nextExperiment: { title: 'Organizar una lista de trabajo ficticia', next: 'Revisar si falta alguna tarea en el ejemplo local.', state: 'observed', attempts: 1 } },
  { ...base, id: 'qa-3', title: 'Entorno', status: 'paused', recurrence: { kind: 'interval', everyMs: 1_800_000 },
    nextExperiment: { title: 'Revisar recursos del laboratorio', next: 'Comprobar memoria y disponibilidad agregadas, sin modificar el equipo.', state: 'pending', attempts: 0 } },
  { ...base, id: 'qa-4', title: 'Creatividad', status: 'scheduled', recurrence: { kind: 'interval', everyMs: 2_700_000 },
    nextExperiment: { title: 'Validar un prototipo ficticio', next: 'Comparar solamente los resultados sintéticos de la prueba.', state: 'blocked', attempts: 3 } },
]

const resident = {
  id: 'qa-resident', title: 'Finix · vigilancia residente', status: 'scheduled', createdBy: 'system',
  executionPolicy: 'companion-resident', delivery: 'work',
  nextRunAt: '2027-01-01T06:54:43Z', recurrence: { kind: 'interval', everyMs: 1800000 },
  recentHistory: [{ status: 'completed', finishedAt: '2027-01-01T06:24:43Z',
    summary: JSON.stringify({ identity: 'finix', tools: 253, capabilities: 406, degraded: 0,
      failed: 0, repeated: 0, due: 0, running: 0, memory: 'normal', next: 'verify',
      inventory: { state: 'reduced', baselineTools: 802, baselineCapabilities: 955,
        consecutive: 2, since: '2027-01-01T05:54:43.000Z', review: true } }) }],
}
const rows = new URLSearchParams(location.search).has('resident') ? [resident] : items

document.body.style.fontFamily = 'var(--dsw-font-family)'
document.body.style.margin = '0'
document.body.style.background = '#f7f6f2'
const connection = { rpc: { call(_channel, endpoint) {
  if (endpoint !== 'list') throw Error('QA only reads')
  return Promise.resolve({ ok: true, value: rows })
} } }
const root = document.getElementById('root')
if (!root) throw Error('Missing QA mount')
if (new URLSearchParams(location.search).has('sidebar')) {
  root.dataset.phoenixTaskSidebar = 'true'
  root.style.width = '240px'
}
createRoot(root).render(createElement(TaskCenter, { connection, onClose: () => {}, companion: true }))
