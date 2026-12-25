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
    if (job.status?.status_str === 'error') throw new Error('Local ComfyUI job failed')
    const image = job.outputs?.output?.images?.[0]
    if (!image || !/^phoenix-flux_\d+_\.png$/u.test(image.filename)
      || image.subfolder !== '' || image.type !== 'output') throw new Error('Unrecognized FLUX output receipt')
    const query = new URLSearchParams({ filename: image.filename, type: 'output' })
    const bytes = await boundedBytes(await request('/view?' + query), signal)
    if (bytes.length < 32 || !bytes.subarray(0, 8).equals(signature)) throw new Error('FLUX did not return PNG bytes')
    return bytes
  }
}
