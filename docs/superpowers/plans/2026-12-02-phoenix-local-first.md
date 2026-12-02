# PHOENIX local-first Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkboxes.

**Goal:** Make local inference a tested shared foundation for Kira and the separate PHOENIX space, including durable handoffs.

**Architecture:** Keep authoritative task and permission state in the host. Give the model a bounded projection of the current objective, relevant history and real tool results. Maintain separate conversation scopes while sharing local capacity and approved tooling.

**Tech Stack:** TypeScript, Cordis, Vitest, existing PHOENIX task ledger and local adapters.

**Spec:** docs/superpowers/specs/2026-12-02-phoenix-personal-space-design.md on the design branch, plus the local-first direction agreed with Arisnachy in voice.

## Global Constraints

Local first for Kira and PHOENIX. No required ORIÓN route, no implicit cloud handoff, and no relaxed access or test gates. Work in an isolated branch only.

## Review Focus

Preserve the host's latest scheduled goal, completed active tool IDs, workspace instructions, model privacy, and scheduler priority after restarts.

## Task 1: Admit current scheduled objectives under context pressure

- [x] Add failing cases in `packages/llm/llm-pi-ai/tests/context.spec.ts` for a host-scheduled task with a long prior user turn and a host condition with no prior human anchor, both followed by a live tool pair.
- [x] Run the focused tests and verify overflow before the change.
- [x] In `packages/llm/llm-pi-ai/src/context.ts`, recognize the active goal emitted by the known scheduler when choosing the bounded request suffix. Do not change durable history, tool permissions or routing.
- [x] Run context, tool grounding and neighboring scheduler tests; commit only validated changes.

## Next verified increments

- [ ] Exercise real tool discovery, schema validation and failure recovery on the selected local adapter, including a request that would otherwise overflow.
- [ ] Connect the PHOENIX space to private scoped host sessions, and add durable Kira-to-PHOENIX task handoffs with priority, cancellation, resume and no duplicate external effect.
- [ ] Test both entry points locally through context pressure, a real authorized tool, host restart and deliberate contention; verify physically on the target hardware before release claims.
