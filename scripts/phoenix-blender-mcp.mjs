#!/usr/bin/env node
/**
 * Trusted Blender Lab MCP stdio launcher for PHOENIX.
 *
 * Prefer the user's already-synced local Python environment. It works without
 * another Git checkout, uv lock, or network connection. Other installations
 * retain the official v1.0.2 uvx fallback.
 *
 * Never print progress on stdout: the MCP JSON-RPC stream owns that channel.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'

const PINNED_SOURCE = 'git+https://projects.blender.org/lab/blender_mcp.git@v1.0.2#subdirectory=mcp'
const environment = { ...process.env, BLENDER_MCP_HOST: '127.0.0.1', BLENDER_MCP_PORT: '9876' }

// PHOENIX/Git wrappers may leave a half-populated Git config tuple behind.
// Such environment variables make uvx's Git subprocess fail before startup.
for (const key of Object.keys(environment)) {
  if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i.test(key)) delete environment[key]
}

const localAppData = process.env.LOCALAPPDATA
const directory = localAppData
  ? join(localAppData, 'PHOENIX', 'tools', 'blender_mcp', 'mcp')
  : undefined
const executable = directory
  ? join(directory, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin',
    process.platform === 'win32' ? 'blender-mcp.exe' : 'blender-mcp')
  : undefined
const useLocal = directory !== undefined && executable !== undefined
  && existsSync(join(directory, 'pyproject.toml')) && existsSync(executable)

// Desktop processes may inherit an outdated PATH. Resolve a real executable
// from PATH and the same installation locations used by the Blender doctor.
// Do not use a command shell; managed Blender activation may provision its fixed
// official runtime on Windows unless the operator disables that behavior.
function resolveUvExecutable(name) {
  const windows = process.platform === 'win32'
  const user = process.env.USERPROFILE || homedir()
  const local = process.env.LOCALAPPDATA
  const directories = [
    ...(process.env.PATH ?? '').split(delimiter).map(part => part.trim().replace(/^"|"$/g, '')),
    process.env.UV_INSTALL_DIR,
    join(user, '.local', 'bin'),
    join(user, '.cargo', 'bin'),
    ...(windows ? [
      join(user, 'scoop', 'shims'),
      local && join(local, 'Microsoft', 'WinGet', 'Links'),
      local && join(local, 'Programs', 'uv'),
      process.env.ProgramData && join(process.env.ProgramData, 'chocolatey', 'bin'),
    ] : []),
  ]
  if (windows && local) {
    // WinGet portable packages may be installed before their PATH links refresh.
    const packages = join(local, 'Microsoft', 'WinGet', 'Packages')
    try {
      for (const entry of readdirSync(packages)) {
        if (/^astral-sh\.uv_/iu.test(entry)) {
          const root = join(packages, entry)
          directories.push(root)
          try {
            for (const nested of readdirSync(root, { withFileTypes: true })) {
              if (nested.isDirectory() && /^uv-/iu.test(nested.name)) {
                directories.push(join(root, nested.name))
              }
            }
          } catch { /* Incomplete portable package. */ }
        }
      }
    } catch { /* WinGet package cache is absent. */ }
  }
  for (const directory of new Set(directories)) {
    if (!directory || !isAbsolute(directory)) continue
    const candidate = join(directory, windows ? name + '.exe' : name)
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch { /* A missing or stale installation is not a candidate. */ }
  }
  return undefined
}

// Cross-process cooldown prevents reconnect storms from repeatedly installing
// the same dependency. Only a user-scoped, exact WinGet package is allowed.
function provisionWindowsUv() {
  if (process.platform !== 'win32' || !localAppData
    || !isAbsolute(localAppData)
    || process.env.PHOENIX_BLENDER_AUTO_INSTALL_UV === '0') return
  const winget = join(localAppData, 'Microsoft', 'WindowsApps', 'winget.exe')
  if (!existsSync(winget)) {
    process.stderr.write('PHOENIX Blender MCP: WinGet unavailable; automatic UV repair cannot proceed.\n')
    return
  }
  const state = join(localAppData, 'PHOENIX', 'tools', 'blender_mcp')
  const marker = join(state, 'uv-provision-attempt')
  const cooldownMs = 10 * 60 * 1000
  try {
    mkdirSync(state, { recursive: true })
    // Exclusive time-slot files serialize concurrent launches. The adjacent
    // slot check also limits retries across a time-slot boundary.
    const slot = Math.floor(Date.now() / cooldownMs)
    for (const previous of [slot - 1, slot]) {
      if (existsSync(marker + '-' + previous)) return
    }
    writeFileSync(marker + '-' + slot, '', { flag: 'wx' })
  } catch {
    // Do not install if the cooldown cannot be acquired safely.
    return
  }
  process.stderr.write('PHOENIX Blender MCP: restoring missing official Astral UV runtime.\n')
  const result = spawnSync(winget, [
    'install', '--id', 'astral-sh.uv', '--exact', '--source', 'winget',
    '--scope', 'user', '--silent', '--disable-interactivity',
    '--accept-package-agreements', '--accept-source-agreements',
  ], {
    env: environment,
    stdio: ['ignore', 'ignore', 'ignore'],
    windowsHide: true,
    shell: false,
    timeout: 60_000,
  })
  if (result.status !== 0) {
    process.stderr.write('PHOENIX Blender MCP: UV provisioning did not complete; retries are throttled.\n')
  }
}

let uvx = useLocal ? undefined : resolveUvExecutable('uvx')
let uv = useLocal || uvx ? undefined : resolveUvExecutable('uv')
if (!useLocal && !uvx && !uv) {
  provisionWindowsUv()
  // Re-resolve absolute paths without requiring a new PHOENIX process or PATH.
  uvx = resolveUvExecutable('uvx')
  uv = uvx ? undefined : resolveUvExecutable('uv')
}
const command = useLocal ? executable : uvx ?? uv
const args = useLocal ? [] : [
  ...(uvx ? [] : ['tool', 'run']),
  '--from', PINNED_SOURCE, 'blender-mcp',
]

if (!command) {
  process.stderr.write('PHOENIX Blender MCP: UV unavailable after preflight; check WinGet or install Astral UV manually.\n')
  process.exit(1)
}

const child = spawn(command, args, {
  env: environment,
  stdio: 'inherit',
  windowsHide: true,
  shell: false,
})

child.once('error', error => {
  process.stderr.write(`PHOENIX Blender MCP launch failed: ${error.message}\n`)
  process.exitCode = 1
})
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0)
})
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal)
  })
}
