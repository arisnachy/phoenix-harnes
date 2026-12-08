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
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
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
// Do not use a command shell or download software without explicit consent.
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
  for (const directory of new Set(directories)) {
    if (!directory || !isAbsolute(directory)) continue
    const candidate = join(directory, windows ? name + '.exe' : name)
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch { /* A missing or stale installation is not a candidate. */ }
  }
  return undefined
}

const uvx = useLocal ? undefined : resolveUvExecutable('uvx')
const uv = useLocal || uvx ? undefined : resolveUvExecutable('uv')
const command = useLocal ? executable : uvx ?? uv
const args = useLocal ? [] : [
  ...(uvx ? [] : ['tool', 'run']),
  '--from', PINNED_SOURCE, 'blender-mcp',
]

if (!command) {
  process.stderr.write('PHOENIX Blender MCP: uv/uvx executable not found. Install Astral uv (Windows: winget install --id astral-sh.uv -e), then reconnect Blender Lab.\n')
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
