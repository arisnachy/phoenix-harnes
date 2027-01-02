# Agent Note: owner-managed memory and relevant recall

Status: implemented

English | [中文](2027-01-01-personal-memory.zh.md)

## Problem

Remembering isolated facts did not cover dated achievements, open commitments or relevant project decisions. Two projections of one statement could disagree after a correction. Unassigned searches inherited the most recently active project.

## Decision

Build an exact index for active facts from the ledger. Resolve time ranges by the Host calendar and rely on explicit user statements about tone, completion and decisions. Keep validated procedures and failure learning in their existing consumers. Reconcile duplicate projections on replay. Review changed scopes and refresh observed scopes once each local night while running. Use loopback Settings with explicit actions for editing, copying and forgetting.

## Alternatives considered

Streaming unfinished drafts to the Host risks persisting sensitive input. Instead the Host prepares keys and bounded terms when indexing durable records. Automatically pooling projects would make unrelated personal facts visible.

## Consequences

Project boundaries use existing PHOENIX project IDs. Explicit owner copies are independent. Tombstones preserve the original history. A reminder is evidence of intent and grants no authority to act. The deterministic recognizers cover limited phrasings. Tests exercise restarts, edits, scoped queries, stale actions, loopback HTTP and Settings interactions.
