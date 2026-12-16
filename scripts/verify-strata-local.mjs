/** Register a user-owned Strata configuration only after a live loopback generation. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const [root, model, port] = process.argv.slice(2)
if (!root || !/^phoenix-[a-z0-9][a-z0-9_-]{0,118}$/u.test(model ?? '')
  || !/^[1-9]\d{0,4}$/u.test(port ?? '') || Number(port) > 65535) {
  throw new Error('Usage: node scripts/verify-strata-local.mjs <install-root> <phoenix-model-id> <port>')
}
const file = join(root, 'strata-' + model + '.json')
const bytes = await readFile(file)
const cfg = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))
const args = cfg.args
const index = Array.isArray(args) ? args.indexOf('--max-context') : -1
const context = index < 0 ? 0 : Number(args[index + 1])
if (cfg.model_name !== model || cfg.api_key || (cfg.host ?? '127.0.0.1') !== '127.0.0.1'
  || !Number.isSafeInteger(context) || context < 1024 || args.lastIndexOf('--max-context') !== index) {
  throw new Error('Invalid Strata model identity, host or context')
}
const base = 'http://127.0.0.1:' + port
async function request(path, body) {
  const response = await fetch(base + path, {
    redirect:'error', signal:AbortSignal.timeout(120000),
    ...(body ? { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(body) } : {}),
  })
  if (!response.ok) throw new Error('Strata HTTP ' + response.status)
  return response.json()
}
async function check() {
  const h = await request('/health')
  if (h.service !== 'strata' || h.loaded !== true || h.model !== model || h.max_context !== context || h.api_key) {
    throw new Error('Strata identity mismatch')
  }
}
await check()
const marker = randomUUID().slice(0, 8)
const result = await request('/v1/chat/completions', {
  model, messages:[{ role:'user', content:'Return exactly this string and nothing else: ' + marker }],
  stream:false, temperature:0, max_tokens:256, chat_template_kwargs:{ enable_thinking:false },
})
if (result.choices?.[0]?.message?.content?.trim() !== marker) throw new Error('Live challenge failed')
await check()
if (!bytes.equals(await readFile(file))) throw new Error('Configuration changed during inference')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const folder = join(root, '.strata-mcp')
await mkdir(folder, { recursive:true })
const target = join(folder, model + '.verified.json')
const tmp = target + '.' + randomUUID()
await writeFile(tmp, JSON.stringify({ model, context, generated:true, sha256 }), { flag:'wx' })
await rename(tmp, target)
console.log(JSON.stringify({ model, context, sha256 }))
