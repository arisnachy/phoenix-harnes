# Agent Note: selective recall of user facts and decisions

Status: implemented

English | [中文](2027-01-01-fast-memory-recall.zh.md)

## Problem

Unrelated notes shared a mutable key. Direct questions could miss the recall gate, and raw chat entries occupied the limited results before the prompt filtered them.

## Decision

Recognize explicit user statements, assign separate keys to supported facts and keep independent notes and decisions with their reasons. For automatic recall, rank active evidence within the conversation's project using in-memory ID sets rebuilt from the ledger. Read the actual record on lookup and invalidate indexes on correction and deletion. Keep explicit history search available.

## Alternatives considered

Attaching all history would consume context and disclose unrelated material. A second model call for every query adds latency.

## Consequences

Restart tests cover corrections, project scope, deletion and selective context. No extra inference is required. Unrecognized phrasing may still require explicit search. This does not reconstruct previously overwritten values or change existing project identifiers. Prompt assembly measurements do not measure model response time.
