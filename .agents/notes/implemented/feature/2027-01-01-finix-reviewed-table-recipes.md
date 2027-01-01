# Agent Note: reusable reviewed table recipes

Status: implemented

English | [中文](2027-01-01-finix-reviewed-table-recipes.zh.md)

## Problem

A native Finix cycle can retain a verified inert table prototype, but human-reviewed reusable procedures only support numbers; useful table definitions must be rebuilt after a session factory expires.

## Decision

Extend the existing `phoenix_recipe` tool with `save-table` and `run-table`, accepting a structured object or the mutually exclusive legacy JSON string. Reuse the bounded pure table verifier; validate exact fixtures and cap the reviewed definition at 2,000 bytes. Reject known credential/contact patterns before asking or saving. Require exact human ASK approval (sensitive, Cancel recommended); reject automatic, duplicate or conflicting answers, cancellation and scope changes. Persist the exact definition and SHA-256 identity in the existing cognitive ledger using a separate versioned table prefix. Share the existing 32-row historical quota and per-scope write mutex with numeric recipes. Verify the actual active ledger readback and record provenance; on reuse, re-check the hash, active status, approved table source, project/exact-session scope and fixture evaluation. The operation remains root-session only. A bounded list operation exposes only identifiers, kinds and input/output field schemas of valid active procedures, never fixture values, free-text titles, or another scope. No executable code, permission changes, external action, automatic skill promotion, new database or recurring task.

## Alternatives considered

A new store would duplicate scope and lifecycle logic. Installing a generated tool directly would bypass the existing review boundary. Reusing the ledger and the pure table interpreter supports a narrow reusable skill without enlarging its authority. Older versions ignore the separate table prefix and retain numeric-only behavior.

## Consequences

A user can approve a bounded text-table procedure once, rediscover it in the scope-local catalog after a restart, and reuse its exact identifier with new literal rows in the same scope. The receipt is supplied-fixture evidence, not independent validation or broader permission. Forgotten, tampered, wrong-scope, ambiguous-transport and subagent calls are refused. Numeric recipes keep their previous identifiers, transport and behavior, with stronger shared approval and ledger verification.

## Testing

A native tool registry test first fails because the operation is unavailable, then passes with exact review, automatic refusal, deduplication, reopening, scope isolation, subagent refusal and tamper detection. Additional tests reproduce acceptance of known credential/contact fixture patterns, duplicate contradictory approval and an unverified write; all are corrected. Historical quotas are shared across table and numeric records. A real LearningMemoryService test opens a new actual context and ledger, saves fictitious values with synthetic approval, reopens from disk, executes a previously unseen row, verifies other-session refusal and tombstones the isolated record. The relevant 269 functional tests across 44 suites and 55 adaptive tests pass. A provenance regression confirms that a matching hash alone cannot turn an unrelated memory row into an approved table procedure. Catalog tests verify legacy empty JSON, bounded output, mixed numeric and table metadata, corruption, scope, child denial, omission of fixture values and actual cold reopen.
