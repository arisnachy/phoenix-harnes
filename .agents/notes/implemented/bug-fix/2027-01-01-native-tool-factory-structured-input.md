# Agent Note: native structured input for temporary tool factory

Status: implemented

English | [中文](2027-01-01-native-tool-factory-structured-input.zh.md)

## Problem

A private synthetic local model test tried to create a reusable inventory formula. In about 150 seconds it issued twelve calls, six of which failed. The factory rejected a no-payload list call and the model repeatedly supplied a serialized expression, a boolean output identifier, and initial variable names as step dependencies. A successful arithmetic check did not create a reusable tool.

## Decision

Keep the existing session-owned deterministic numeric DAG compiler and legacy JSON-string transport. Add a structured payload and a single-expression creation form with named inputs and output, an expression JSON tree, and three to eight fixtures. A numeric expected value is shorthand for the single named output; the same verifier still independently evaluates the expression on each supplied input. List accepts no payload; other operations require one. Reject conflicting transports, unknown fields, malformed expressions and failed or duplicated fixtures. Permit a lowercase underscore in the session-only ID. Allocate a session slot only after a definition passes validation, so rejected attempts cannot exhaust the 64-slot registry. Return useful repair hints, not automatic changes to test values, and never execute text or grant new permissions.

## Alternatives considered

Requiring the model to repair the old nested JSON indefinitely consumes time and does not guarantee a result. Executing arbitrary code or accepting unverified formulas would remove the existing safety and semantic checks. A short structured factory contract plus the same verifier supports both simple and advanced tools without a second interpreter.

## Consequences

Tool creation remains local, temporary, session scoped, and non-effectful. Legacy programs and fixtures retain their prior contract. The model must still produce valid expressions and expected values; caller-supplied fixtures are not independent proof of correctness. A separate real model trial is required after installation to measure the improved success rate.

## Testing

Two registered tool integration tests reproduced the rejected calls before the change. The corrected tool accepts no-payload list, builds the synthetic restock formula with three distinct tests, returns a verified receipt and computes an independently chosen fourth case as thirteen. Further tests reject cross-session execution, conflicting transports, missing payload, executable text, prototype-like output names, duplicates, wrong expectations, and mixed program forms. A regression test reproduces sixty-four rejected definitions exhausting every slot, then proves a valid tool can still be created after the fix. All 70 tool-living module tests passed.
