# Declarative flow contract, stage 1

The browser-safe `@phoenix-ai/dsh-workflow/flow` entry point exposes `validateFlowDefinition(unknown)` and `simulateFlow(unknown, unknown)`. A V1 flow has stable id/version, typed scalar input schema, nodes, typed node-port references, declared output references, a node budget, and a manual trigger. Recipe nodes must name an exact id, version, and SHA-256 digest and declare their intended ports; **this does not attest the recipe exists or grant permission**. `validateFlowDefinition` returns a freshly normalized immutable plan with a deterministic topological order and `executionAuthorized: false`.

Supported nodes:

- Input: selects a typed declared input, exposing one `value` port.
- Condition: exact equality on same-typed scalars; ordered comparisons only on numbers. Exposes boolean `value`.
- Recipe: hypothetical only; never resolves or evaluates recipe content. All declared outputs remain unknown unless the node is unreachable.
- Join: selects a sole active source with a shared type; zero active sources is unreachable, multiple possible sources is ambiguous. It never guesses a winner.

Conditions, recipes and joins may be gated on a boolean port. Unknown gates cannot be treated as false or true. The simulator propagates known, unknown and unreachable values, labels each node, and returns `simulationOnly: true`, `executionAuthorized: false`, and `effectsExecuted: 0`. It has no IO, timers, tools, eval, worker, registry lookup, model call, permission escalation or state mutation. Recipe declarations, join ambiguity and simulated statuses are not tool receipts or evaluation evidence.

The input boundary is JSON-compatible data (not live objects/proxies). Unknown fields, unsafe property names, accessor/hidden properties, nonstandard prototypes, invalid references and types, duplicate IDs, and cycles are rejected. Up to 64 nodes, 16 fields/ports per record, 64-character IDs, finite numbers with magnitude at most 1e12, strings of at most 4096 characters. Only manual triggers are accepted; no loops (even bounded), parallel scheduling, events, I/O-capable tools, runtime verification, UI rendering, state persistence, checkpointing or cross-session registration in V1.

The graph topology helper has the same depth-first dependency order as the existing `tool-living/src/amplifier.ts` compile operation but does not replace it in this stage. The legacy amplifier's native source-import gates run without a built workspace. A future reviewed package-boundary migration can make both share topology without requiring new runtime dependencies or breaking those gates; no second numeric evaluator or workflow executor was introduced. The legacy amplifier's input/output availability checks remain intact.

Run `pnpm test:flow-contract` or `node --test packages/workflow/workflow/tests/flow-validator.node-test.mjs`. The inventory fixture exercises known conditions, hypothetical recipes, exclusive merges, invalid references/types/cycles/limits/prototypes, and immutable outputs. The next Host stage must independently validate exact registered recipe version/digest, privileges, scope, input/output types, review evidence and a durable execution journal before dispatch. A simulated result must never be used as authoritative completion.
