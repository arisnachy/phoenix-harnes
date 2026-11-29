# Experimental PHOENIX Server workspace

This is a development-only, isolated HTTPS service for issue #2255. It does not expose the existing PHOENIX Host RPC, credentials, tools, personal conversations or Healthia data. It is not ready for Internet-facing production use.

## Local trial

Use Node 22.19+ or 24, a dedicated private data directory with OS-level access controls, and a trusted HTTPS certificate for the configured origin. Do not reuse the existing personal PHOENIX data directory. Keep the default loopback binding until the security review is complete.

Set environment variables:
- PHOENIX_SERVER_DATA: private directory containing server.sqlite
- PHOENIX_SERVER_ORIGIN: exact HTTPS origin (including non-default port)
- PHOENIX_SERVER_TLS_CERT and PHOENIX_SERVER_TLS_KEY: certificate and private key paths
- PHOENIX_SERVER_BIND: optional bind address; defaults to 127.0.0.1

Run `node scripts/phoenix-server-gateway.mjs bootstrap <username>` once, supplying the password on stdin using a secure input mechanism (never command-line arguments or shell history). Then run `node scripts/phoenix-server-gateway.mjs` and open the configured origin. Account invitations are single-use secrets; deliver them privately. The project owner grants membership using the invited user's ID. Browser sessions persist for 30 days unless revoked. Chat updates are polled approximately every 1.5 seconds. No default credentials or public signup exist.

Tests: `node --test scripts/phoenix-server-foundation.test.mjs scripts/phoenix-server-gateway.test.mjs`.

## Security and release limits

The gateway is not a reverse proxy. Do not forward legacy Host endpoints to it or expose the personal Host alongside it on the network. TLS setup, filesystem ACLs, backup/restore, service installation, browser-level tests, MFA/passkeys, persistent audit and production abuse controls require validation. Existing users, memories, files, tools and models are not migrated. Before wiring Kira or Orion, enforce scoped authorization at all RPC/tool execution boundaries, isolate filesystem and credentials, and prove cross-user denial and revocation. No agent should inherit unrestricted host-owner authority. Do not promote to stable as a production-ready multi-user server until these requirements pass.

## Password and project content

Username and password are the normal login method; invitations only activate an account. No passkey or biometric prerequisite. Password changes require the current password and revoke all existing sessions. Project notes and small attachments are stored in SQLite with project membership checks on every read and write. Limits: 150,000 bytes per attachment, 500 content items and 20 MiB total per project. These notes are not yet automatically injected into Kira's context; existing personal memory and arbitrary host files remain inaccessible.

## Windows launch

Under a dedicated limited Windows account, create a private JSON configuration containing data, origin, tlsKey and tlsCert paths. Provision the data directory and ACLs first. Run `powershell -NoProfile -File scripts/phoenix-server-windows-launch.ps1 -ConfigPath <private-config.json>`. This launcher deliberately binds only to loopback and does not install a Windows service or task. A separately provisioned noninteractive service account, secure remote access and restart/recovery validation remain deployment work.

## Agent runtime bridge and boot task

The gateway can accept an injected createServerAgentBridge instance. The adapter takes a trusted project-only runtime (estimate/runTurn), uses the admission scheduler, passes only bounded project messages and notes, and stores attributed agent replies. The default CLI still supplies no runtime; agent actions are therefore disabled, not simulated. The production Kira/Agent Teams and Orion adapter must enforce OS/filesystem/tool/credential isolation and durable execution receipts before injection. Scope mode is a contract, not an OS sandbox. Job state is now durable; admission and active cancellation remain process-local. A single-server startup lock protects restart reconciliation. Interrupted jobs are marked interrupted, not automatically replayed: external effects may already have occurred. Agent results and completion are committed in one SQLite transaction. A new explicitly authorized request is needed after review. This does not promise exactly-once external effects.

The optional Windows task installer uses a separately provisioned limited local account, an at-startup trigger, and bounded restarts. It does not open the network or install under SYSTEM. Use Install/Status/Uninstall in scripts/phoenix-server-windows-task.ps1. Installation requires administrator rights, correct private ACLs and the dedicated account password supplied interactively. This is a scheduled task, not a native Windows service; actual boot and recovery have not been validated on the target machine.

## Hardware capacity

The capacity detector measures OS available CPU parallelism and free RAM, reserves one CPU slot and 4 GiB RAM by default, and sets VRAM to zero unless the trusted runtime supplies a verified available-VRAM measurement. The refresh helper updates the admission pool conservatively. It is not yet wired to the production Orion telemetry or GPU backend.
