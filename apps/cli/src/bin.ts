#!/usr/bin/env node
/**
 * dsh — command-line entry. Dynamic imports per mode keep unrelated modes out
 * of each dispatch path; the adapter prints and exits for
 * `--help`/`--version`/a parse error, so only a valid mode reaches the switch.
 * @module @phoenix-ai/dsh/bin
 */

/* v8 ignore file -- built-bin acceptance exercises this self-executing dispatch. */

import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLayeredEnv } from '@phoenix-ai/dsh-app-boot'
import { dshHomePath } from '@phoenix-ai/dsh-home-paths'
import { parseDshArgs } from './args.ts'
import { phoenixSupervisorSourceRoot, preparePhoenixWebRuntime } from './phoenix-runtime-freshness.ts'

// Both the source tree (apps/cli/src) and the bundled bin (apps/cli/lib) sit
// one directory under apps/cli, so the checked-in manifest resolves with the
// same relative hop from either artifact.
/** This app's version, read from its checked-in package.json. */
function readVersion(): string {
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
  ) as { version?: unknown }
  return typeof manifest.version === 'string' ? manifest.version : '0.0.0'
}

const rawArgs = process.argv.slice(2)

// `pnpm phoenix` historically launched the Web Host directly. On Windows that
// bypassed phoenix-windows-supervisor.mjs, so an update restart could terminate
// the Host and return control to PowerShell before the prepared candidate was
// activated and relaunched. Route every direct Windows Web launch through the
// supervisor. The Host process started by that supervisor carries the guard
// below, preventing recursion while keeping the normal CLI invocation intact.
const directWebArgs = rawArgs[0] === 'web' ? rawArgs.slice(1) : []
const directWebIsHelp = directWebArgs.some(argument => argument === '-h' || argument === '--help')
const directWebHasUnsafeWildcardHost = directWebArgs.some((argument, index) =>
  argument === '--host' && directWebArgs[index + 1] === '0.0.0.0',
)

if (
  process.platform === 'win32'
  && rawArgs[0] === 'web'
  && !directWebIsHelp
  && !directWebHasUnsafeWildcardHost
  && process.env.PHOENIX_UPDATE_SUPERVISED !== '1'
) {
  const durableSupervisor = resolve(
    fileURLToPath(new URL('../../../scripts/phoenix-windows-supervisor.mjs', import.meta.url)),
  )
  if (existsSync(durableSupervisor)) {
    const runtimeSourceRoot = resolve(durableSupervisor, '..', '..')
    const freshnessStartedAt = Date.now()
    try {
      preparePhoenixWebRuntime(runtimeSourceRoot)
    } catch (error) {
      console.error(`[PHOENIX] runtime freshness check failed: ${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    }

    console.error(`[PHOENIX STARTUP] source runtime/build freshness checks: ${String(Date.now() - freshnessStartedAt)}ms`)

    const supervisorSourceRoot = phoenixSupervisorSourceRoot(runtimeSourceRoot)
    const supervisor = resolve(supervisorSourceRoot, 'scripts', 'phoenix-windows-supervisor.mjs')
    const forwardedArgs = rawArgs.slice(1)
    if (forwardedArgs[0] === '--') forwardedArgs.shift()
    const result = spawnSync(process.execPath, [supervisor, ...forwardedArgs], {
      // Supervisor code may come from a newer verified isolated runtime, but its
      // working directory stays on the durable checkout that owns Git/control state.
      cwd: runtimeSourceRoot,
      env: process.env,
      stdio: 'inherit',
      windowsHide: false,
    })
    if (result.error !== undefined) {
      console.error(`[PHOENIX] Windows supervisor launch failed: ${result.error.message}`)
      process.exit(1)
    }
    process.exit(result.status ?? 1)
  }
}

// Codex marketplace management is a PHOENIX launcher capability rather than a
// profile capability. Keep it outside the legacy `dsh plugin` pnpm forwarder:
// the two commands manage different plugin formats and must not reinterpret
// each other's arguments.
if (rawArgs[0] === 'codex-plugin') {
  const { runCodexPlugin } = await import('./codex-plugin.ts')
  process.exit(runCodexPlugin(rawArgs.slice(1)))
}

// Codex CLI itself is updated independently from the PHOENIX source tree.
// The managed runtime lives under DSH_HOME and is activated only after an
// official stable npm release passes a local smoke test.
if (rawArgs[0] === 'codex-update') {
  const script = resolve(fileURLToPath(new URL('../../../scripts/phoenix-codex-cli-update.mjs', import.meta.url)))
  const result = spawnSync(process.execPath, [script, ...rawArgs.slice(1)], {
    cwd: resolve(script, '..', '..'),
    env: process.env,
    stdio: 'inherit',
    windowsHide: true,
  })
  process.exit(result.status ?? 1)
}

// Superpowers is an upstream skill methodology bridged directly into PHOENIX.
// Keep it outside profile parsing so sync/verify can repair a fresh install
// even when no agent profile can boot yet.
if (rawArgs[0] === 'superpowers') {
  const { runSuperpowers } = await import('./superpowers.ts')
  process.exit(runSuperpowers(rawArgs.slice(1)))
}

// OpenClaw skills are a launcher capability rather than a profile plugin:
// syncing and auditing them must work before any profile is parsed or booted.
if (rawArgs[0] === 'openclaw-skills') {
  const { runOpenClawSkills } = await import('./openclaw-skills.ts')
  process.exit(runOpenClawSkills(rawArgs.slice(1)))
}

// Upstream intake is deliberately a separate process: a failed network fetch,
// bridge sync, or rollback cannot become a PHOENIX boot failure.
if (rawArgs[0] === 'upstream-update') {
  const script = resolve(fileURLToPath(new URL('../../../scripts/phoenix-upstream-update.mjs', import.meta.url)))
  const result = spawnSync(process.execPath, [script, ...rawArgs.slice(1)], {
    cwd: resolve(script, '..', '..'),
    env: process.env,
    stdio: 'inherit',
    windowsHide: true,
  })
  process.exit(result.status ?? 1)
}

if (rawArgs[0] === 'nvidia') {
  const { runNvidiaCapabilities } = await import('./nvidia-capabilities.ts')
  process.exit(await runNvidiaCapabilities(rawArgs.slice(1)))
}

if (rawArgs[0] === 'doctor') {
  const { runDoctor } = await import('./doctor.ts')
  process.exit(await runDoctor())
}

if (rawArgs[0] === 'chatgpt-web') {
  const { runChatGptWebBridge } = await import('./chatgpt-web-bridge.ts')
  process.exit(await runChatGptWebBridge(rawArgs.slice(1)))
}

const invocation = parseDshArgs(rawArgs, readVersion())

switch (invocation.mode) {
  case 'profile': {
    const [{ runProfile }, { startPhoenixUpdateWatcher }] = await Promise.all([
      import('./profile-boot.ts'),
      import('./phoenix-update-watch.ts'),
    ])
    // `dsh codex-plugin enable <name>` builds this patch entirely from public
    // plugin metadata and environment-variable references. Loading it here
    // makes enabled Codex MCP servers native PHOENIX tools on the next boot,
    // while PHOENIX_CODEX_PLUGINS=off provides a fail-safe bypass.
    const patches = [...invocation.patches]
    const codexPatch = dshHomePath('codex', 'enabled.patch.yml')
    if ((process.env.PHOENIX_CODEX_PLUGINS ?? 'on').trim().toLowerCase() !== 'off'
      && existsSync(codexPatch) && !patches.includes(codexPatch)) {
      patches.push(codexPatch)
    }


    // Connectors installed from Settings / connector_install are persisted as
    // a generated owner-local overlay. Loading the overlay on every profile
    // keeps installed MCPs available after PHOENIX restarts without baking
    // user-specific endpoints into the repository.
    const managedMcpPatch = dshHomePath('mcp', 'managed.patch.yml')
    if ((process.env.PHOENIX_MANAGED_MCP ?? 'on').trim().toLowerCase() !== 'off'
      && existsSync(managedMcpPatch) && !patches.includes(managedMcpPatch)) {
      // Legacy patches (including old Notion, Canva and Supabase installs)
      // lacked loader inject. Repair BEFORE Cordis loads them: migrating in
      // pluginInventory's async startup effect happens after activation and
      // cannot recover providers that already missed the authorization service.
      // A malformed persisted row would otherwise fail the entire Loader before
      // pluginInventory's asynchronous recovery can start. Run the SAME strict
      // Host validator here, preserving accepted connectors and quarantining
      // the byte-exact original with owner-only permissions.
      const { recoverManagedMcpOverlay } = await import('@phoenix-ai/dsh-host-plugin-inventory')
      const recovery = await recoverManagedMcpOverlay(managedMcpPatch)
      if (recovery.backupCreated) {
        console.warn(`[PHOENIX MCP] isolated ${recovery.quarantined} invalid connector row(s) before boot; ${recovery.recovered} valid row(s) retained (private backup saved)`)
      }
      const { repairManagedMcpDependenciesBeforeBoot } = await import('./managed-mcp-preboot.ts')
      const repaired = await repairManagedMcpDependenciesBeforeBoot(managedMcpPatch)
      if (repaired > 0) {
        console.info(`[PHOENIX MCP] restored authorization dependencies for ${repaired} legacy connector(s) before boot`)
      }
      patches.push(managedMcpPatch)
    }

    const { ctx } = await runProfile({
      environment: loadLayeredEnv('dsh'),
      profile: invocation.profile,
      patchFiles: patches,
      args: invocation.args,
    })
    // A failed profile boot must leave no updater child behind holding the
    // launcher's inherited stdio open. The updater belongs to the long-lived
    // Phoenix Web host only: starting it for one-shot/headless profiles can
    // outlive the app and keep inherited stdout/stderr pipes open after the
    // CLI result is already complete.
    if (invocation.profile === 'web') {
      startPhoenixUpdateWatcher()
      if (process.env.PHOENIX_NVIDIA_CATALOG_SYNC === '1') {
        const { startNvidiaCatalogRefresh } = await import('./nvidia-capabilities.ts')
        const stop = startNvidiaCatalogRefresh()
        ctx.effect(() => stop, 'NVIDIA catalog metadata refresh')
      }
    }
    break
  }
  case 'plugin': {
    const { runPlugin } = await import('./plugin.ts')
    process.exit(runPlugin(invocation.profile, invocation.args))
    break
  }
  case 'dump-config': {
    const { runDumpConfig } = await import('./dump-config.ts')
    runDumpConfig(invocation.profile, invocation.defaultOnly, invocation.patches)
    break
  }
  default:
    invocation satisfies never
    throw new Error(`dsh: unhandled invocation mode ${JSON.stringify(invocation)}`)
}
