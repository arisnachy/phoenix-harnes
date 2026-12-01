# Native cognitive execution

English | [中文](phoenix-cognitive-execution.zh.md)

The HARDNESS model-tool composition exposes `phoenix_cognitive_execute` using the existing fresh spawn provider. No upstream package is installed, no new model manager, memory store, or execution permissions are created.

- **analyze**: pass 2–6 already authorized, non-sensitive source fragments (each <= 2400 characters) and a task. Each fragment receives a separate fresh inference; a further fresh call synthesizes the observed findings; more than three fragments are reduced in groups of three before final synthesis. Use the existing scoped read/search tools to acquire source slices; repeat on compact findings for larger tasks within the mission budget. This is bounded hierarchical map/reduce, not an unlimited context window or the upstream RLM implementation.
- **experiment**: compare two supplied prompt variants using the exact same 2–3 independent test cases. Each variant/case gets a fresh inference. Expected answers never enter worker prompts. Report exact-match scores and regressions; no automatic promotion. The caller must supply independently authored, reserved cases. This is an executable paired evaluation primitive, not DSPy/GEPA training.
- **optimize**: generate one candidate from one or two training examples, then use the same paired evaluation on disjoint held-out cases. Reject duplicate inputs and train/test overlap. The candidate is returned as a proposal, never installed automatically.
- Workers run sequentially on the current explicitly configured provider and model route, filter inherited tools and request only the structured result (scope-local protocol tools remain; this is not a sandbox), have a delegation depth cap of one, and receive cancellation plus a two-minute per-tool deadline. A missing compatible fresh provider or explicit route fails closed. A fresh session does not guarantee global-memory isolation; do not pass private or credential-bearing sources.

Use this only when a selected HARDNESS workflow and remaining ORION capacity justify the extra calls. FAST and ordinary chat should not invoke it. Each run must pass actual model/provider admission and does not waive the existing tool, plan, approval, or verification gates. A completed result is observed model output, not independent truth verification.

Tests cover separation of source fragments, reduction of actual outputs, held-out references, regression rejection, input bounds, failure, cancellation, and worker and tool entry points, hierarchical reduction and train/test separation. Provider-level integration and comparative performance still require runtime validation.
