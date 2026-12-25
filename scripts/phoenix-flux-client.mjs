import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fluxWorkflow } from './phoenix-flux-workflow.mjs'

const signature = Buffer.from([137,80,78,71,13,10,26,10])
const maxBytes = 12_000_000
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u

async function boundedBytes(response, signal) {
  const chunks = []
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing FLUX response body')
  let count = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      count += value.byteLength
      if (count > maxBytes) throw new Error('FLUX response exceeds size limit')
      chunks.push(value)
    }
    return Buffer.concat(chunks, count)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

/** Keep the owner-local raw traceback in the runtime log, not in model-visible errors. */
function fluxExecutionError(status, promptId, graph) {
  const entries = Array.isArray(status.messages) ? status.messages : []
  const detail = entries.findLast(entry => Array.isArray(entry) && entry[0] === 'execution_error'
    && entry[1]?.prompt_id === promptId)?.[1]
  const nodeId = typeof detail?.node_id === 'string' && Object.hasOwn(graph, detail.node_id) ? detail.node_id : undefined
  const nodeType = nodeId === undefined ? undefined : graph[nodeId].class_type
  const exception = typeof detail?.exception_type === 'string' ? detail.exception_type.slice(0, 128) : ''
  const message = typeof detail?.exception_message === 'string' ? detail.exception_message.slice(0, 2048) : ''
  let code = 'PHOENIX_FLUX_EXECUTION'
  let diagnosis = 'Fallo de ejecucion del motor local; consulta el registro de la ejecucion.'
  if (nodeId !== undefined && (/\b(?:OutOfMemoryError|CUDAOutOfMemoryError)\b/u.test(exception) || /CUDA out of memory|CUDA error: out of memory/iu.test(message))) {
    code = 'PHOENIX_FLUX_GPU_MEMORY'
    diagnosis = 'VRAM insuficiente; libera recursos y verifica la reserva antes de reintentar.'
  } else if (nodeId !== undefined && /\b(?:FileNotFoundError|ModuleNotFoundError)\b/u.test(exception)) {
    code = 'PHOENIX_FLUX_DEPENDENCY'
    diagnosis = 'Falta un archivo o dependencia del motor; verifica la instalacion antes de reintentar.'
  } else if (nodeId !== undefined && /CUDA error: (?:device-side assert|illegal memory access|invalid device)/iu.test(message)) {
    code = 'PHOENIX_FLUX_CUDA'
    diagnosis = 'Fallo de CUDA; verifica el dispositivo y recupera el trabajador antes de reintentar.'
  }
  const error = new Error('FLUX [' + code + ']' + (nodeType ? ' (' + nodeType + ')' : '') + ': ' + diagnosis)
  error.code = code
  if (nodeId !== undefined) error.nodeId = nodeId
  return error
}
/** Run the pinned generation graph against an isolated, local ComfyUI process. */
export async function generateFluxPng(args, { port, signal, fetchImpl = fetch }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local ComfyUI port')
  signal = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)])
  const base = new URL('http://127.0.0.1:' + port)
  const request = async (path, init) => {
    signal.throwIfAborted()
    const res = await fetchImpl(new URL(path, base), { ...init, redirect: 'error', signal })
    if (!res.ok) throw new Error('Local ComfyUI HTTP ' + res.status + ' on ' + path.split('?')[0])
    return res
  }
  if (args.secondaryReference !== undefined && !(args.reference instanceof Blob)) throw new Error('Secondary FLUX reference requires a primary image')
  const uploadReference = async source => {
    if (source === undefined) return undefined
    if (!(source instanceof Blob)) throw new Error('Expected verified reference bytes')
    const suffix = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[source.type]
    if (!suffix || source.size === 0 || source.size > maxBytes) throw new Error('Invalid FLUX source image')
    const filename = 'phoenix-' + randomUUID() + '.' + suffix
    const form = new FormData()
    form.append('image', source, filename)
    form.append('type', 'input')
    const uploaded = await (await request('/upload/image', { method: 'POST', body: form })).json()
    if (uploaded.name !== filename || uploaded.subfolder !== '' || uploaded.type !== 'input') throw new Error('Unrecognized FLUX input receipt')
    return filename
  }
  const reference = await uploadReference(args.reference)
  const secondaryReference = await uploadReference(args.secondaryReference)
  const prompt = fluxWorkflow({ ...args, reference, secondaryReference })
  const submitted = await (await request('/prompt', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, client_id: randomUUID() }),
  })).json()
  if (!idPattern.test(submitted.prompt_id)) throw new Error('Missing local ComfyUI job ID')
  for (;;) {
    const pending = await (await request('/history/' + submitted.prompt_id)).json()
    const job = pending[submitted.prompt_id]
    if (!job) { await sleep(750, undefined, { signal }); continue }
    if (job.status?.status_str === 'error') throw fluxExecutionError(job.status, submitted.prompt_id, prompt)
    const image = job.outputs?.output?.images?.[0]
    if (!image || !/^phoenix-flux_\d+_\.png$/u.test(image.filename)
      || image.subfolder !== '' || image.type !== 'output') throw new Error('Unrecognized FLUX output receipt')
    const query = new URLSearchParams({ filename: image.filename, type: 'output' })
    const bytes = await boundedBytes(await request('/view?' + query), signal)
    if (bytes.length < 32 || !bytes.subarray(0, 8).equals(signature)) throw new Error('FLUX did not return PNG bytes')
    return bytes
  }
}
