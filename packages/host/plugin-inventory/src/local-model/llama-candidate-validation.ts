import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { LocalModelPaths } from './paths.js'

/** Compute the executable identity after verified archive extraction.
 * @param file - Managed candidate executable.
 * @returns Lowercase SHA-256 of the executable.
 */
export async function candidateExecutableHash(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** Find a newer staged CPU candidate only if its recorded binary identity still matches.
 * @param paths - Managed runtime root.
 * @param pinned - Original supported build.
 * @returns An isolated executable, never a replacement of the pinned runtime.
 */
export async function findStagedCpuCandidate(paths: LocalModelPaths, pinned: string): Promise<string | undefined> {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !/^b\d{1,8}$/u.test(pinned)) return undefined
  try {
    const entries = await readdir(paths.runtimesDir, { withFileTypes: true })
    const builds = entries.flatMap(entry => {
      const match = /^candidate-(b(\d{1,8}))-cpu$/u.exec(entry.name)
      const tag = match?.[1]
      const number = Number(match?.[2])
      return entry.isDirectory() && tag !== undefined && number > Number(pinned.slice(1))
        ? [{ name: entry.name, tag, number }] : []
    }).sort((left, right) => right.number - left.number).slice(0, 8)
    for (const build of builds) {
      try {
        const directory = path.join(paths.runtimesDir, build.name)
        const marker = path.join(directory, 'phoenix-candidate.json')
        const executable = path.join(directory, 'llama-server.exe')
        const [meta, binary] = await Promise.all([lstat(marker), lstat(executable)])
        if (!meta.isFile() || meta.size > 64 * 1024 || !binary.isFile() || binary.size <= 0 || binary.size > 512 * 1024 ** 2) continue
        const parsed = JSON.parse(await readFile(marker, 'utf8')) as { build?: unknown; backend?: unknown; promoted?: unknown; executableSha256?: unknown }
        if (parsed.build !== build.tag || parsed.backend !== 'cpu' || parsed.promoted !== false
          || typeof parsed.executableSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(parsed.executableSha256)) continue
        if (await candidateExecutableHash(executable) === parsed.executableSha256) return executable
      } catch { /* incomplete/corrupt staging is never selected */ }
    }
  } catch { /* missing staging directory is normal */ }
  return undefined
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

async function responseObject(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok || response.body === null) throw new Error('Candidate response unavailable')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 1024 * 1024) throw new Error('Candidate response too large')
      text += decoder.decode(part.value, { stream: true })
    }
    text += decoder.decode()
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  return record(JSON.parse(text) as unknown)
}

/** Exercise the actual chat endpoint before exposing an opt-in candidate.
 * @param base - Allocated loopback server.
 * @param modelPath - Exact already selected GGUF path.
 * @param context - Existing admitted physical context, unchanged.
 * @param fetcher - Injectable transport.
 * @returns Whether the candidate preserved model/context and returned the synthetic code.
 */
export async function probeLlamaCandidate(base: string, modelPath: string, context: number, fetcher = fetch): Promise<boolean> {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(base) || !Number.isSafeInteger(context) || context <= 0) return false
  const signal = AbortSignal.timeout(60_000)
  try {
    const props = await responseObject(await fetcher(base + '/props', { redirect: 'error', signal }))
    const actualPath = props['model_path']
    if (typeof actualPath !== 'string' || path.normalize(actualPath) !== path.normalize(modelPath)
      || record(props['default_generation_settings'])['n_ctx'] !== context || props['total_slots'] !== 1) return false
    const token = 'PHX-' + randomBytes(4).toString('hex').toUpperCase()
    const output = await responseObject(await fetcher(base + '/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Return exactly this code without explanation: ' + token }],
        stream: false, temperature: 0, max_tokens: 64 }),
    }))
    const choices = output['choices']
    const first = Array.isArray(choices) ? record((choices as unknown[])[0]) : {}
    const content = record(first['message'])['content']
    const usage = record(output['usage'])['prompt_tokens']
    return typeof content === 'string' && content.trim() === token && typeof usage === 'number' && usage > 0
  } catch { return false }
}
