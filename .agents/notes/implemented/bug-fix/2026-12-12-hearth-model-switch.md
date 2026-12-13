# Agent Note: Release idle Hearth memory between local models

Status: implemented

English | [中文](2026-12-12-hearth-model-switch.zh.md)

## Problem

A supervised native runner retained RAM after selection moved to another Ollama tag. The host also suppressed calibration for every tag, reset the reasoning preference and retrieved unrelated failed procedures from answer-format words.

## Decision

The authenticated gateway serializes parking with checkpoint saves and verifies the native slot is idle. The supervisor retains ownership. The next chat verifies artifacts and starts the same backend before evaluating native token overlap. A parked runner permits calibration of a different tag. The manager persists thinking by model. A constrained discovery turn selects the configured local persona and relevant procedure manuals while preserving unknown policy sections and tool permissions. A cold native request can place the variable identity block later without migrating warm checkpoints.

## Alternatives considered

**Unload all local processes.** Other applications own some of them and an active generation can lose work.

**Force compressed cache on every machine.** Changing format invalidates the existing checkpoint and can hurt throughput. CUDA uses Q8 only when the estimated full model fits with Q8 and does not fit with F16.

## Desktop startup for new tags

The supervisor can admit an installed GGUF with a measured context and enough free RAM without another model's captures. It verifies registry references, plain prompt wrappers, sampling defaults, the native model path and context. Unsupported overlays stay with Ollama. An automatic plan prefers F16 and can select Q8 when only that allocation fits. A matching CPU profile can opt into Q8 with Flash Attention. Cache identities separate the formats. A change of format requires a cold pass.

## Recurrent rollback after updates

A longer textual match can still have evicted the required native checkpoint. Among disk candidates within 64 tokens of the longest overlap, prefer the shortest rewind. Preserve the actual saved length when priming a generated turn. An exact verified prefix still takes precedence over a partial disk match. In desktop testing, a 35,888-token match reused zero tokens while a nearby 35,871-token match restored 35,581 usable tokens.

## Consequences

Parking trades a cold worker launch for RAM. It cannot guarantee admission of a second model. Model and hardware checks remain mandatory. A profile edit to a legacy prompt may still require one cold migration. Procedure selection depends on the user text and available tool names. Matching output format alone no longer retrieves unrelated attempts.
