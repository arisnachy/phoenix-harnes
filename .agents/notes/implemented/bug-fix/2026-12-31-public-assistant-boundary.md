# Agent Note: keep local planning behind the public assistant boundary

Status: implemented

English | [中文](2026-12-31-public-assistant-boundary.zh.md)

## Problem

A local adapter can deliver a private pre-tool directive as ordinary text. The agent recorded deltas before the authoritative block arrived. Historical RPC and mobile speech could then repeat the same content even when a separate public summary was present.

## Decision

Classify structural private channels before language repair and assembly. For unmarked local prose require an anchored self-instruction, operational or policy evidence and corroboration from intent or native tool use. Preserve ordinary preambles, user messages, tool arguments, public progress and final answers. Retain private reasoning for the engine. Exclude adapter replay from public events. Project old text blocks and their source deltas on history reads. Android history, speech and preview decisions use the same assistant projection.

## Alternatives considered

Suppressing every preamble hides real progress. A locale filter breaks multilingual answers. Client-only changes leave raw fragments on the wire.

## Consequences

Ambiguous prefixes can wait until the tool boundary or finish. Unmarked prose classification is conservative and cannot guarantee detection of arbitrary paraphrases. No stored session is rewritten. Synthetic regression tests cover fragmented text, authoritative blocks, calls, replay, mobile speech, notification previews and public summaries.

For the separately reproduced third-person task recap followed by imperative editorial directives, require local provenance, a tool boundary, an anchored response-style command plus independent privacy or terminal brevity evidence outside quoted examples. A paginated read that ends in the middle of a step may finish classification against that exact immutable step, without expanding the returned page. The tests also require the existing host-rpc client provenance on child prompts.
