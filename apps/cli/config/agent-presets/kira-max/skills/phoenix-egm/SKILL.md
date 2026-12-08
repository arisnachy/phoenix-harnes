---
name: phoenix-egm
description: Adaptive Elephant-Goldfish planning and independent review for nontrivial designs, risky changes, research plans, implementation readiness and drift audits using PHOENIX Agent Teams and HARDNESS.
---

# PHOENIX Adaptive EGM

Native adaptation inspired by [Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model) (Apache-2.0 upstream). This is a PHOENIX-authored workflow, not the upstream plugin. Kira remains the lead (Elephant); fresh specialists are Goldfish. HARDNESS owns workflow, mission budgets and verification; the selected provider and its existing runtime own routing and resource admission; Finix may track an already authorized persistent mission. Do not create parallel orchestrators.

## Intake and drafting
- Preserve the original request, explicit constraints, authorization and acceptance criteria; improve clarity without expanding scope.
- Inspect actual files, direct callers, tools, runtime state and resource limits as relevant. Separate observed facts, assumptions and unavailable evidence.
- Produce a bounded review artifact in the authorized workspace or existing mission artifact surface, with objective, baseline evidence, alternatives, proposed design, risks, implementation steps, tests, rollback and open decisions. Do not require filesystem writes in plan mode; use the existing plan artifact/approval mechanism where permitted.

## Adaptive review selection
- FAST: zero additional reviewer calls for trivial work; one focused fresh review for explicit review or a material issue when budget permits.
- STANDARD: one or two fresh reviewers for nontrivial design; cover comprehension and implementation feasibility.
- DEEP: up to three fresh reviewers in a wave (or fewer according to HARDNESS budget); cover scope/alternatives, comprehension, design critique, scope recheck and implementation readiness, combining lenses when capacity is limited.
- These are upper bounds, not quotas. Use the current provider budget, context window and RAM/VRAM signals where available. Serialize reviews on constrained local inference or when capacity signals are unavailable; never load extra models merely to simulate a team. No provider switch without respecting selection and permissions.

## Dispatch
Check actual tool registration and fresh provider support. Use spawn_teammate with context: fresh and a unique name, or an existing explicitly fresh subagent route with equivalent evidence. Do not use fork. Do not fake independent review if no fresh route works.
Pass only target artifact, authorized baseline references, assigned review lens, read-only scope and reporting schema. For the comprehension lens use the document alone: ask the reviewer to restate requirements before identifying ambiguity. Do not pass lead conversation, earlier reasoning, peer opinions or secrets. Instruct the reviewer not to consult personal/conversation memory, modify source, send external requests, or delegate further. A fresh session does not guarantee sandbox isolation from shared files or global memory: avoid sensitive artifacts unless the existing permissions and isolation are sufficient. Never weaken approval or sandbox policy.

Reviewer brief:
- Read the specified artifact and only permitted baseline references.
- Independently identify concrete defects and cite artifact sections, file paths or test evidence. Do not infer approval from missing data.
- Return verdict pass / revise / blocked and findings with severity blocker / major / minor, location, evidence, impact and suggested correction. Distinguish unavailable evidence from confirmed defects.
- No implementation or changes during review.

## Consolidation and exit
Kira validates findings against the original request and evidence, deduplicates by scope and cause, and records disposition fix / contest with rationale / defer with authorized risk acceptance. A failed or missing reviewer is not a clean pass; retry at most once with a fresh context if budget permits. A material unresolved blocker prevents a claim of reviewed readiness. Re-review changed material only, at most two adaptive rounds unless the existing mission budget or explicit request permits more. Do not silently convert a failure into a pass. Stop on cancellation, budget exhaustion or a genuine external dependency; record the exact blocker and available partial evidence.
For existing design documents, drift review compares claims with current source, tests and configuration, reports mismatches and asks for genuine architectural trade-offs only when needed. Never modify code simply to match obsolete documentation.
Do not bypass the user approval in explicit plan mode or any existing sensitive-action permission. Review does not grant execution authority. After authorization execute with existing tools, run actual tests, verify the result against acceptance criteria, and preserve verified lessons without secrets.
