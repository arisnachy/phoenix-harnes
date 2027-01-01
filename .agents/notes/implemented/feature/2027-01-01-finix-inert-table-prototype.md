# Agent Note: retain verified table prototypes as inert Finix documents

Status: implemented

English | [中文](2027-01-01-finix-inert-table-prototype.zh.md)

## Problem

A read-only table recipe could be verified during a governed initiative cycle, but the factory's temporary creation expires and the approved draft workflow only retained numeric recipes or model-written plain text. A prototype could be lost before the owner reviewed it.

## Decision

Bind the actual table-recipe-test receipt to the exact structured definition using a separate SHA-256 definition fingerprint. Require the existing owner-approved draft mode, a current-cycle matching native call and one successful result, exact fields, supplied fixture count and both fingerprints. Reject duplicate calls/results, ambiguous transports, missing or stale evidence, and any mismatched definition. The Host builds an inert text document containing the synthetic definition and explicit proof limitations; the proposal kind table-tool is not a persisted executable recipe. Persist the legacy document kind, so older versions can still read the ledger, review or download the artifact, and the established content hash, deduplication, owner delivery and quota rules remain valid. No new permissions, code evaluation, files apart from approved draft delivery, network or automatic installation. Previously emitted table receipts remain usable for aggregate evidence counts but cannot produce a bound prototype.

## Alternatives considered

A new persisted executable kind would introduce rollback compatibility and permission problems. Storing model-written proof would not bind the result to the actual verifier. An inert host-built document uses the existing governed artifact path and preserves a useful starting point for review.

## Consequences

A governed Finix cycle can verify and retain a small text-table prototype instead of losing it on restart. The owner receives a review document, not an installed tool. Synthetic fixtures do not establish independent generalization or authorize use of personal data. Existing approved numeric and document drafts retain their formats. The session factory displays the actual list, prepare, run or remove operation, not an advance claim of successful creation.

## Testing

Tests reproduce the absent definition fingerprint and verify the current native amplifier proof. Reject missing permission, altered definition, previous-turn evidence, malformed or duplicate results, ambiguous payloads, mismatched counts and model-supplied document text. Confirm the document survives an isolated real JSON ledger reload and manual cancellation, and repeat occurrences do not duplicate the same artifact. Legacy non-bound receipt counts remain supported, with no draft promotion. Focused draft, delivery, runtime, registry and policy suites pass (62 tests), including the actual executor path with a task-approved draft schema. A separate registered tool presentation test reproduces the misleading creation label and checks all four corrected labels. Runtime checks reject malformed non-boolean success flags and remain type-aware lint clean in the new receipt and test modules; old unrelated diagnostics in the shared tool registry file are untouched.
