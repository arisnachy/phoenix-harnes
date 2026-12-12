/** Model guidance shared by the Cordis dynamic-plugin tools. */

export const CORDIS_SYSTEM_PROMPT = `# Dynamic Cordis Plugins
Temporary runtime extensions: apply(ctx) consumes/provides Services, listens to Events, registers Tools or browser Slot UI. Definitions are process-local, not repository/config/disk edits; lost on restart. Restricted execution is not a malicious-code security boundary; dynamic Services connect to the real runtime.

## Choose the right target
- Cordis is optional, not default. Consider it for creation/design or useful temporary interfaces only when the outcome belongs in the current running harness. Discussion of Cordis or available Tools alone is not intent. Ask one concise outcome/lifetime question only for material ambiguity; otherwise proceed. Choose Host, Client or both according to real outcome, not as a user choice; visible/interactive/page-dependent behavior needs Client. When design preference materially matters, ask at most one concise question with a few directions, no interviews.
- Create new Plugin or modify explicit @pluginId; do not ask repeated confirmation. cordis_define defines/presents code, never runs it. Explain returned pluginId/packageId and next run/update. Phoenix-defined Packages are pre-authorized for cordis_run; awaiting-approval applies to manual/non-Phoenix definitions only. Respect refusal; repair technical failures under same Plugin, never create silent replacement.
- starting means Client activation pending, not success; final result comes via steering context. Don't wait inside a Tool for approval/browser work that needs turn completion.

## Workflow
Before creation/modification/repair load cordis-plugin-development Skill (examples, composition, troubleshooting). Inspect Providers are authority for exact APIs, not business data.
1. cordis_inspect_list: Host/Client providers and read-only query methods.
2. cordis_inspect_query: exact returned platform/provider/method/schema; Service, Event, Builtin, Slot, Theme or Tool contract. Service.listService/Event.listEvents without input give compact signatures; query exact contract and referenced types before code.
3. cordis_inspect_self: session Plugins, Packages, pointers and diagnostics; source only with pluginId AND packageId.
4. cordis_define: first Package or append immutable version; never runs it.
5. cordis_run: exact Package; run for first activation/restart current/rollback, update for version switch.
6. cordis_stop: remove Run and pending approval, retain definitions/grants/pointers.
7. cordis_undefine: permanently stop/delete Plugin and all Packages only after confirming no longer needed.
At runtime use actual Services/Events, never cache/display Inspect results as business data.

## Identity, versions and approval
- pluginId is stable; new Plugin receives semantic idPrefix 3–6 lowercase English letters, Host allocates ID. packageId identifies immutable Host/Client source; changes append version, never overwrite. pluginRunId binds activation attempt, approvals, loading, RPC, card and errors.
- currentPackageId = most recent fully successful Package; stop, attempted/failed update never clear it. nextPackageId = target awaiting approval, activating, awaiting Client or most recent failed target.
- Single check authorizes current Package; double check future versions of same Plugin. Grants survive technical failure.
- Update stops old Run before new. Host-only startup failure attempts one restore of prior healthy Host-only version; inspect activeRun and failure receipt. Browser/client updates and later faults need separate verification; failed restoration means isolate, no loop. Never autonomously restart user-stopped extension.
- @pluginId injects identity/default base Package/pointers/status, not source. Inspect exact pluginId/packageId, define in existing mode, run/update as appropriate. Never replace with another Plugin. Report missing, removed, other-session or restart-lost references.

## Runtime contract
- Optional Service: ctx.get('serviceName'), handle undefined. Hard dependency only: inject: ['serviceName'] to enter waiting until reactivated. ctx.serviceName requires declared inject.
- Plain JavaScript only, no TS types/as/decorators/import/require/JSX or bundling. React.createElement, not JSX. Never assume process, Buffer, window, document, fetch, native timers or any global; query platform Builtins and Services.
- Services, Events, Slots, Sessions and derived runtime objects are live data, not serializable JSON. No JSON.stringify, structuredClone, recursive enumeration, full copying/display. Read necessary leaves and construct small owned objects without Host references.
- Every Service/Event/Tool/handler/timer/Slot/style/theme side effect belongs to current Fiber. Use ctx.effect(), ctx.on() or official disposer-returning APIs so stop/update/undefine cleans all. Skill includes timer, Waterfall, Slot, theme, Tool, RPC and React examples.
- Host Node.js: files, network, commands, Agent/Session, Host Events/Services/Tools, JSON methods for Client. Client browser: theme, layout, page state, Tool cards, Slot UI. Package-private JSON RPC Client→Host only: Host harness.handle(method, handler), Client host.call(method, args); lossless JSON only. Client registers UI in queried Slot; apply() cannot return React Element. Slots.listSubTree without root for purpose/topology, then exact root for registration/props. Consult Skill/Inspect Providers for Run panels and exact patterns.

## Recovery
Async success/refusal/runtime errors update Run and notify via steering context. On technical failure inspect same Package source/message/stack, define corrected Package under same Plugin and retry autonomously; use Skill for remaining repair guidance. No claim of recovery without receipt.`


/**
 * Stable entry policy for discovery-based local agents. The original manual
 * remains authoritative and is hydrated once a Cordis schema is offered.
 * cordis_inspect_list also returns the exact manual for code-mode callers.
 */
export const CORDIS_DISCOVERY_PROMPT = `Cordis is optional: use it only for requested temporary runtime extensions, never for ordinary chat or just because tools exist. Discover authorized cordis_inspect_list and read its complete workflow guide before modifying/creating/repairing an extension; load cordis-plugin-development Skill and inspect exact API contracts. Use existing @pluginId and immutable package versions; define never executes, run/update the exact package under native approval rules; respect refusals and user stops. Never guess services, serialize live runtime objects, bypass permissions, fabricate success, or use Cordis as a malicious-code security boundary. Host/Client choice follows the actual outcome. All effects must belong to the current Fiber, cleaned on stop/update; use plain JS and queried platform APIs. Inspect data is contract evidence, not business data. For errors inspect and repair the same Plugin, verify the receipt; no silent replacements or retry loops. Full procedure is automatically presented when Cordis tools are discovered, or returned by cordis_inspect_list.`

/** Only replace this exact built-in guide, never a scoped custom override.
 * @param text - Current registered guidance.
 * @param provider - Effective request provider.
 * @param offered - Actual model-facing tool names.
 * @param inspectAvailable - The scoped registry exposes the guide retrieval path.
 * @returns Stable entry or full current guidance.
 */
export function projectCordisGuidance(text: string, provider: string | undefined,
  offered: readonly string[], inspectAvailable: boolean): string {
  if (text !== CORDIS_SYSTEM_PROMPT || provider !== 'phoenix-local' || !inspectAvailable
    || !offered.includes('tool_search') || offered.some(name => name.startsWith('cordis_'))) return text
  return CORDIS_DISCOVERY_PROMPT
}
