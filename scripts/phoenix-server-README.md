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
