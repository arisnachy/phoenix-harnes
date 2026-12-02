import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

async function regularTree(path: string): Promise<void> {
  const info = await lstat(path)
  if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new Error('Invalid NVIDIA bundle entry')
  if (info.isDirectory()) for (const entry of await readdir(path)) await regularTree(join(path, entry))
}

/** Fail closed for the dedicated managed NVIDIA root.
 * @param directory - Managed skill directory.
 * @param signal - Optional cancellation.
 * @returns Whether the pinned certificate and bundle signature verify.
 */
export async function verifyManagedNvidiaSkill(directory: string, signal?: AbortSignal): Promise<boolean> {
  const certificate = process.env.PHOENIX_NVIDIA_CERTIFICATE
  const pin = process.env.PHOENIX_NVIDIA_CERT_SHA256
  if (!certificate || !pin || !/^[a-f0-9]{64}$/iu.test(pin)) return false
  try {
    signal?.throwIfAborted()
    await regularTree(directory)
    if (!(await lstat(certificate)).isFile()) return false
    const signature = join(directory, 'skill.oms.sig')
    if (!(await lstat(signature)).isFile()) return false
    const hash = createHash('sha256').update(await readFile(certificate)).digest('hex')
    if (hash !== pin.toLowerCase()) return false
    await execute('model_signing', ['verify', 'certificate', directory, '--signature', signature, '--certificate_chain', certificate], {
      timeout: 30_000, windowsHide: true, maxBuffer: 256 * 1024, ...(signal ? { signal } : {}),
    })
    return true
  } catch {
    signal?.throwIfAborted()
    return false
  }
}

/** Check that the signed name matches the managed directory.
 * @param directory - Managed skill directory.
 * @param name - Parsed signed skill name.
 * @returns Whether the names match.
 */
export function matchesManagedNvidiaName(directory: string, name: string): boolean {
  return basename(directory) === name
}
