# Agent Note: repair verified local tool and Finix QA type contracts

Status: implemented

English | [中文](2027-01-01-finix-qa-tool-contracts.zh.md)

## Problem

The auxiliary consumers CI gate reported strict TypeScript lint debt in the Finix local qualification tests and model-facing Living tool registration. Local reproduction found 37 and 12 diagnostics respectively, even though the functional tests passed. Explicit safeguards also appeared redundant to the type checker because tool arguments and cancellation signals are statically narrowed.

## Decision

Keep the existing denial branches, exact approval requirements, and cancellation propagation. Validate external operation literals at the runtime boundary instead of removing fail-closed checks. Pass the mandatory tool cancellation signal directly; the approval service still handles optional callers. Parse procedure arguments as unknown and verify their object shape before accessing named fields. Preserve the table procedure's exact two-field requirement and reject invalid non-object inputs. In the isolated QA tests, return real promises from synthetic transport callbacks, narrow request URLs and serialized JSON instead of coercing arbitrary objects, validate the receipt object, and use the established Node test registration pattern. No rules, baselines, approval settings, or real task state are changed.

## Alternatives considered

Removing defensive checks or increasing the repository lint baseline would hide the boundary problem and could change denial behavior. Replacing the synthetic transport with network tests would also violate isolation and would not resolve the type contracts.

## Consequences

The affected tests retain the same real verification semantics and the tool registry retains its approval and cancellation controls. Invalid serialized input is rejected before field access rather than relying on an incidental exception. Other pre-existing monorepo lint and duplication findings remain separate outstanding work.

## Testing

The exact scoped type-aware lint command now returns zero diagnostics in the three affected files. All 79 tests in 12 Living suites and all eight Finix QA tests pass, including malformed procedure inputs, scoped memory and explicit approval. This does not claim the full monorepo consumers gate or duplication threshold is green.
