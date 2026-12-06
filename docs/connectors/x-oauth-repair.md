# X/Twitter: repairing OAuth in Phoenix

English | [中文](x-oauth-repair.zh.md)

## Separate identities

- `x-docs`: public official documentation; it **does not** authorize an account.
- `x-api`: the user's X account; requires an X Developers app and OAuth 2.0 consent.
- `x-api-phoenix`: Phoenix's own previously created and verified X account, with a separate identity and user credential. Official registration may require human intervention.

Phoenix installs the official [xurl](https://github.com/xdevplatform/xurl) bridge via local MCP. A running process, connector card or tool listing **does not prove an authenticated session**.

## Authorize

1. Open the [X Developer Console](https://console.x.com/) and verify that OAuth 2.0 is enabled with permissions appropriate to the task. The redirect URL must match `http://localhost:8080/callback` **exactly**, unless a different one was configured officially in xurl.
2. Enter the Client ID and Client Secret **only** in Settings → Connectors → X. Phoenix passes protected vault references to the MCP process, not command-line arguments or chat messages. The official xurl executable also persists its own credentials and tokens in the Windows user profile (`~/.xurl/auth.yml`). Protect that profile and do not read or copy that file into chat.
3. Install or reconnect `x-api`. The xurl bridge's first authorization opens the browser for the Windows user running Phoenix. If it does not open, confirm that `npx` can run on that Host, TCP port 8080 is free and the registered URL matches exactly. Completing initial OAuth can take several minutes.
4. To diagnose locally without revealing tokens, run `npx -y @xdevplatform/xurl auth status` from a terminal in the **same Windows profile**. If the application is already registered locally and xurl cannot handle the callback, use `npx -y @xdevplatform/xurl auth oauth2 --headless` following the official flow. Do not paste authorization codes or return URLs into chat.
5. After authorization, verify with a **real read** using `xurl whoami` or an MCP read tool. Valid OAuth can coexist with `client-not-enrolled` if the application is not in the required API environment or plan. An X plan may incur charges; Phoenix must not activate it silently.

**Do not** confuse xurl OAuth with generic OAuth for HTTP MCP servers. Generic OAuth cannot register an X Developer App on its own. Repair must not delete valid identities, refresh credentials or tokens without evidence of corruption. User X authorization is never reused for the Phoenix account.

## Quick diagnostics

| Symptom | What to check |
| --- | --- |
| Install does not open authentication | Verify xurl, the Host process, the browser on Windows and the callback URL and port 8080 |
| Callback page is rejected | The X Developers URI exactly matches the effective xurl URI |
| 401 or expired token | Reauthorize the correct account and app with xurl |
| `client-not-enrolled` | Check the X API plan and Production environment; this is not a browser issue |
| MCP looks active but cannot query data | This only proves the process and tools are present, not OAuth. Try a real read |

Sources: [official xurl](https://github.com/xdevplatform/xurl), [official X MCP guide](https://github.com/xdevplatform/docs/blob/main/tools/mcp.mdx).
