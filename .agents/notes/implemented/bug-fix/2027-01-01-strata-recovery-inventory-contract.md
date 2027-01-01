# Agent Note: validate Strata recovery inventory boundaries

Status: implemented

English | [中文](2027-01-01-strata-recovery-inventory-contract.zh.md)

## Problem

The current Windows duplicate recovery implementation consumed decoded PowerShell listener rows and engine registration JSON with unchecked member access. A useful local-only December 22 branch narrowed these fields but its older patch never reached the current runtime. The newer ownership ledger and replaced-lease checks must remain intact.

## Decision

Port the boundary validation onto the current implementation rather than replace it with the older branch. Parse listener rows as unknown, detach only the four typed identity fields and discard malformed candidate rows. Parse process registrations as unknown, require the expected engine role, positive process and parent identifiers, supported parent token and exact filename match. Keep liveness, loopback, executable path, owner tokens, profile, queue, authorization and actual unload checks unchanged. The candidate shape alone does not establish ownership or authorize stopping a process.

## Alternatives considered

Blindly merging the older branch risks losing later ledger and replaced-owner improvements. Removing the type checks or adjusting the lint baseline would conceal unchecked boundary data. Live recovery with arbitrary processes is not a valid qualification method.

## Consequences

Recovery uses structurally valid and detached candidate identities and keeps existing fail-closed decisions. No new process operation, permission, background lease or renderer change is introduced.

## Testing

Tests first fail for the absent parsers. After the patch, four focused suites cover malformed listener/process data, real adapter routing through mocked Windows inventory and process liveness, refusal to unload an untracked resident, retained models, same-profile idle duplicates, ownership archives and replaced lease validation. All 61 tests pass; the test guards never stop actual processes or make real network calls. Scoped type-aware lint and Host/client compile are checked.
