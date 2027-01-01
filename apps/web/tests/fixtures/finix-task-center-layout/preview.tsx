import { createRoot } from 'react-dom/client'
import '../../../../../packages/client/ui-theme/src/styles/base.css'
import '../../../../../packages/client/ui-theme/src/styles/design-platform.css'
import { TaskCenter, type TaskCenterConnection } from '../../../../../packages/client/ui-sidebar/src/client/TaskCenter.tsx'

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

document.body.style.fontFamily = 'var(--dsw-font-family)'
document.body.style.margin = '0'
document.body.style.background = '#f7f6f2'
const connection: TaskCenterConnection = { rpc: { call(_channel, endpoint) {
  if (endpoint !== 'list') throw Error('QA only reads')
  return Promise.resolve({ ok: true, value: items })
} } }
const root = document.getElementById('root')
if (!root) throw Error('Missing QA mount')
createRoot(root).render(<TaskCenter connection={connection} onClose={() => {}} companion />)
