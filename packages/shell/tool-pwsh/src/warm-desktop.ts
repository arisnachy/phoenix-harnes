import { stat, unlink, writeFile, rename } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

// Compile only the fixed, package-owned script. Subsequent lines are base64 JSON data.
const bootstrap = `
$ErrorActionPreference = 'Stop'
$utf = [Text.Encoding]::UTF8
$driver = [ScriptBlock]::Create($utf.GetString([Convert]::FromBase64String([Console]::ReadLine())))
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $vars = $utf.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    foreach ($key in $vars.PSObject.Properties) {
      if ($key.Name -notmatch '^PHX_[A-Z0-9_]+$') { throw 'Invalid input field' }
      [Environment]::SetEnvironmentVariable($key.Name, [string]$key.Value)
    }
    $result = (& $driver) -join [Environment]::NewLine
    if ([string]::IsNullOrWhiteSpace($result)) { throw 'Empty desktop receipt' }
    $reply = 'ok:' + [Convert]::ToBase64String($utf.GetBytes($result))
  } catch {
    $reply = 'error:' + [Convert]::ToBase64String($utf.GetBytes($_.Exception.Message))
  } finally {
    foreach ($key in $vars.PSObject.Properties) { [Environment]::SetEnvironmentVariable($key.Name, $null) }
    $vars = $key = $line = $result = $null
  }
  [Console]::WriteLine($reply)
  $reply = $null
}
`

function start(driver: string, owner: string) {
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PHX_/iu.test(key)))
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', bootstrap],
    { windowsHide: true, env })
  let pending: ((error?: Error, value?: string) => void) | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  const close = (error = new Error('Desktop worker stopped')): void => {
    clearTimeout(idle)
    if (current?.child === child) current = undefined
    if (!child.killed && child.exitCode === null) child.kill()
    pending?.(error)
  }
  child.on('error', close)
  child.stdin.on('error', close)
  child.stderr.resume()
  child.once('close', () => close())
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (!pending || !line.startsWith('ok:') && !line.startsWith('error:')) return close()
    const data = Buffer.from(line.slice(line.indexOf(':') + 1), 'base64').toString('utf8').trim()
    if (!line.startsWith('ok:') || !data) return close(new Error(data || 'Empty desktop receipt'))
    idle = setTimeout(() => close(), 60_000)
    idle.unref()
    pending(undefined, data)
  })
  child.stdin.write(Buffer.from(driver).toString('base64') + '\n')
  return {
    child, owner, close, busy: () => pending !== undefined,
    run(fields: Readonly<Record<string, string>>, timeout: number, signal?: AbortSignal) {
      if (pending) throw Error('Desktop input already in progress')
      clearTimeout(idle)
      return new Promise<string>((resolve, reject) => {
        const cancel = (): void => close(new Error('Desktop action cancelled'))
        const timer = setTimeout(() => close(new Error('Desktop action timed out')), timeout)
        pending = (error, value) => {
          pending = undefined
          signal?.removeEventListener('abort', cancel)
          clearTimeout(timer)
          if (error || !value) reject(error ?? Error('No desktop receipt'))
          else resolve(value)
        }
        signal?.addEventListener('abort', cancel, { once: true })
        child.stdin.write(Buffer.from(JSON.stringify(fields)).toString('base64') + '\n')
      })
    },
  }
}
let current: ReturnType<typeof start> | undefined

/**
 * Reuse a warm actuator for consecutive approved commands from one conversation.
 * @param driver - Fixed bundled PowerShell driver.
 * @param owner - Session identifier.
 * @param fields - Validated action arguments.
 * @param timeout - Per-command time limit.
 * @param signal - Abort without replay.
 * @returns Native action receipt.
 */
export function warmDesktop(driver: string, owner: string, fields: Readonly<Record<string, string>>,
  timeout: number, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  if (current?.busy()) throw Error('Desktop input already in progress')
  if (current && current.owner !== owner) current.close()
  current ??= start(driver, owner)
  return current.run(fields, timeout, signal)
}

/**
 * Execute a burst of approved desktop actions sequentially on the warm actuator
 * without tearing down the session between steps.
 */
export async function warmDesktopBatch(
  driver: string,
  owner: string,
  actions: ReadonlyArray<Readonly<Record<string, string>>>,
  perActionTimeout: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const results: string[] = []
  for (const fields of actions) {
    signal?.throwIfAborted()
    results.push(await warmDesktop(driver, owner, { PHX_NO_ACTIVATE: '1', ...fields }, perActionTimeout, signal))
  }
  return results
}

let feed: { path: string; target: string; until: number; stop: () => void } | undefined

/** Follow only an already captured HWND while the owning turn's visible panel requests frames.
 * @param driver - Bundled, fixed desktop driver.
 * @param path - Server-owned observation path.
 * @param target - Verified exact window selector.
 */
export async function followWindow(driver: string, path: string, target?: string): Promise<void> {
  if (process.platform !== 'win32') return
  if (feed && feed.path === path && feed.target === target) {
    feed.until = Date.now() + 90_000
    return
  }
  const previous = feed
  previous?.stop()
  feed = undefined
  if (previous) {
    await unlink(previous.path + '.live').catch(() => undefined)
    if (feed) return
  }
  if (!target || !/^hwnd:0x[1-9a-f][0-9a-f]{0,15}$/iu.test(target)) return
  const lease = path + '.watch'
  const temp = path + '.' + randomUUID()
  const worker = start(driver, path)
  const owner = { path, target, until: Date.now() + 90_000, stop: () => worker.close() }
  feed = owner
  try {
    await writeFile(lease, '', { flag: 'wx', mode: 0o600 }).catch(() => undefined)
    const began = Date.now()
    let connected = false
    while (feed === owner && Date.now() < owner.until) {
      const stamp = (await stat(lease)).mtimeMs
      if (stamp <= began || Date.now() - stamp > 700) {
        if (connected) {
          await unlink(path + '.live').catch(() => undefined)
          connected = false
        }
        if (Date.now() - Math.max(began, stamp) > 20_000) break
        await wait(120)
        continue
      }
      connected = true
      const data = await worker.run({ PHX_ACTION: 'screenshot', PHX_TARGET: target, PHX_PREVIEW: '1' }, 3500)
      if (feed !== owner) break
      if (Date.now() - (await stat(lease)).mtimeMs > 700) continue
      await writeFile(temp, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 })
      if (feed !== owner) break
      await rename(temp, path + '.live')
      await wait(65)
    }
  } finally {
    worker.close()
    await unlink(temp).catch(() => undefined)
    if (feed === owner) {
      feed = undefined
      await unlink(path + '.live').catch(() => undefined)
    }
  }
}
