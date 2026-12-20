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
    idle = setTimeout(() => close(), 30_000)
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
