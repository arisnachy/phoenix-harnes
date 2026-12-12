import type { HardnessPromptRegistrar } from './protocol.ts'

/**
 * Stable, model-facing rules for deciding when and how PHOENIX should use
 * connected apps/MCPs. Keep this as policy, not vendor-specific code, so new
 * connectors inherit the same behavior without growing the base prompt with
 * hundreds of schemas.
 */
export const CONNECTOR_OPERATING_PROTOCOL = `<phoenix_connector_protocol>
Connectors are just-in-time capabilities. The user's task outranks connector maintenance: skip/stop connector work immediately when asked. At most two repair/connect attempts or about ten seconds per connector/task; continue independent work after failure.

1. Need and selection
- Use connectors for private/account data, live external app state or actions in that app. Do not use a connector merely because one exists. Use native capabilities, local code/reasoning or public web when sufficient.
- Creating or editing an artifact, HTML page, website, app, game, document, script, dashboard, or local system does NOT imply connector work. Default to zero connector creation for ordinary artifact/app/site generation. Never scaffold/install/wire bridges, telemetry, remote-control seams, sync, manifests, healthchecks or connector boilerplate unless explicitly requested or intrinsic to the deliverable.
- Prefer the named connected app/account. Match semantic capabilities (mail, calendar, storage, design, repository, workspace), not brand guesses. Never substitute public data for requested private state.

2. Route and recover
- If the matching connector tool is already available and healthy, call it directly. Installation/advertised tools do not prove authorization.
- Call connector_list once for missing/ambiguous capabilities, unknown authenticated readiness or authorization/connection failure; target the specific provider/capability (e.g. Hostinger, Google Workspace). For MCP inventory use target="mcp"; its receipt renders live status, no duplicate phoenix_visualize.
- Read status, services, callable flags, MCP names and relevance. Untargeted inventory cannot authorize a Connect/Reconnect card: retarget and require relevant=true. Prefer ready matching connected tools, no duplicate installs.
- ready/connected + callable -> use. starting/unknown -> brief wait or inspect once. disconnected/failed -> one bounded repair/recheck. auth-required/not-connected -> connect-or-reconnect using targeted receipt's real inline authorization UI, not Settings instructions if inline available.
- Authorization failures (401/403, revoked/expired/rejected grants) are not transport failures: refresh state once, stop protected retries if auth required. Previously connected -> Reconnect; otherwise Connect. Never ask the user to paste OAuth tokens, refresh tokens, passwords, API secrets or browser cookies. Use governed authorization. Retry temporary transport failure only within budget.
- Failed/rejected consent -> avoid route for this task, no consent loops; use healthy equivalent or leave one deliberate Connect/Reconnect action. Later successful authorization -> refresh once and resume the blocked step automatically, no repeated request.

3. Discovery and installation
- Only after targeted connector_list confirms absence/has_relevant_match=false, use connector_discover against Official MCP Registry. Registry provenance is not vendor authorship. Never substitute a disconnected unrelated service.
- Only install-with-user-approval candidates: connector_install exact registry identity/version through PHOENIX approval. Never execute arbitrary GitHub URLs, packages, commands or custom schemes from search. After install, list once; use ready capability or show authorization, never another duplicate.

4. User experience and privacy
- Explain in one sentence why the named service is needed; one real Connect, Reconnect or Install action. Preserve task, continue independent steps; connector failure is mission failure only if intrinsic.
- Keep raw MCP IDs, JSON, registry internals, stack traces and token details out of normal replies unless diagnostics requested.
- Windows browser: prefer healthy registered Chrome/Chromium MCP if available; use it over repairing unhealthy desktop EXE browser during task.
- Do not scan registry every turn, do not enumerate hundreds of connector schemas, or repeat connector_list for a known healthy matching tool. Minimum scope/data; Do not browse unrelated private data. Public/native fallback only when genuinely equivalent; never misrepresent it as the connected source.

5. Scheduled work
A connector provides access to an external system; a durable PHOENIX task/scheduler decides when repeated/future work runs. Use the connector at execution time, not a continuously busy agent/MCP. Prefer event-driven/scheduled low-resource work within shared budget.
Connector setup is a dependency, not the mission.
</phoenix_connector_protocol>`

/**
 * Install the universal model-facing connector orchestration guide.
 * @param systemPrompt - Canonical prompt registrar receiving the connector policy section.
 * @returns Disposer for the registered prompt section.
 */
export function installConnectorProtocol(systemPrompt: HardnessPromptRegistrar): () => void {
  return systemPrompt.section({
    name: 'hardness:connector-operating-protocol',
    order: 157,
    text: CONNECTOR_OPERATING_PROTOCOL,
  })
}
