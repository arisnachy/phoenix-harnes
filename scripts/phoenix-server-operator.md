# PHOENIX Server Intelligence — foundation

This first increment is an opt-in operations layer, not a new agent or Host.
It reuses the existing Windows supervisor and Web entry on other platforms.
The Host is always bound to loopback. Never publish its raw port to the LAN or
Internet; the existing Web startup intentionally rejects all-interface binds.

## Operator workflow

Prepare the normal PHOENIX checkout and build its frontend with the project's
existing build commands before enabling persistent operation.

- Read live local diagnostics: `node scripts/phoenix-server.mjs doctor`.
- Preview static IPv4 arithmetic (does not change settings):
  `node scripts/phoenix-server.mjs plan-ip 10.0.0.50 24 10.0.0.1 1.1.1.1`.
- Run in the foreground without a browser:
  `node scripts/phoenix-server.mjs run 8080`.
- Test: `node --test scripts/phoenix-server.test.mjs`.

The diagnostic probes report missing capabilities as null. Do not publish the
diagnostic output: it can contain local IPs and interface names.

### Linux boot persistence

Run as a dedicated non-root account with a prepared checkout:

```sh
mkdir -p ~/.config/systemd/user
node scripts/phoenix-server.mjs systemd-unit 8080 > ~/.config/systemd/user/phoenix-server.service
systemctl --user daemon-reload
systemctl --user enable --now phoenix-server.service
systemctl --user status phoenix-server.service
```

An administrator may explicitly enable lingering for this account using
`loginctl enable-linger ACCOUNT` after reviewing its access and security.
Without lingering, user-service availability after logout is not guaranteed.
Disable with `systemctl --user disable --now phoenix-server.service`.

### Windows boot persistence

Preview `powershell -NoProfile -File scripts/phoenix-server-task.ps1`.
Run the same command with `-Install` to register a startup task using an
authorized non-admin account, after preparing the checkout for that account.
The scheduler owns the credential; PHOENIX does not persist the password.
The operator must verify permissions and start/reboot behavior. Use Task
Scheduler to start, stop, inspect or remove the task. Do not run two Hosts
on the same port. This is a scheduled boot task, not a native Windows service.

### Private remote access

Install and enroll Tailscale or another approved private network separately;
enable OpenSSH on the server through the operating system and restrict
access to authorized identities. Use a verified SSH host key and key-based
authentication. From an authorized client:

```sh
ssh -N -L 127.0.0.1:8080:127.0.0.1:8080 user@phoenix-z4
```

Open http://127.0.0.1:8080 on the client. Do not use public forwarding,
Tailscale Funnel, or a public raw PHOENIX listener. SSH access is not a
substitute for multi-user authorization; only trusted operators may use it.

## Outstanding acceptance gates

Actual DHCP/IP/DNS mutation needs an approved transaction with conflict
detection, independent timed rollback, interface-specific snapshot and
post-change connectivity checks. No such mutation is enabled in this increment.
Tailscale enrollment, authenticated multi-user gateway, Kira/Finix tool
integration, dashboard, fleet registry, GPU scheduling, container deployment,
backup/restore and hardware-in-loop Windows/Linux tests remain separate
deliverables. Do not infer server readiness from a successful build alone.
