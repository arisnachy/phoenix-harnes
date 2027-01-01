# Agent Note: session-local table tools and read-only Finix verification

Status: implemented

English | [中文](2027-01-01-session-table-tools.zh.md)

## Problem

The temporary tool factory and isolated Finix verification supported numerical recipes only. A useful deterministic workflow for small text tables previously required an unrelated tool, even if no filesystem or external access was necessary.

## Decision

Extend the existing root-session factory, not its permissions or a new executor. Table tools accept 1–12 explicit lowercase columns, up to 64 rows of strings, 1–8 allowlisted steps (trim, lower, upper, filter-equals, project, distinct, sort), and three to eight distinct exact fixtures. Inputs and outputs are bounded to 8 KiB. Canonicalize row keys, reject unknown fields and columns, enforce output limits after transformations, and use a fixture fingerprint to distinguish conflicting definitions of the same tool ID. Return input and output columns in the receipt so the model can reuse the verified tool. The existing numeric contract stays intact. The table verifier can run through the already admitted, read-only phoenix_amplifier in isolated Finix work, but it does not register a tool or persist a table draft. Its receipt only reports count, fingerprint, and explicit limitations. No code evaluation, file/network access, formula evaluation, credentials, private data, or new authorization. Table tools expire with the current session registry (up to 24 hours or Host restart); durable promotion remains numeric-only and owner approved.

## Alternatives considered

Arbitrary code and direct spreadsheet automation grant unnecessary effects for this operation. A second scheduler or a second tool registry would duplicate ownership and lifecycle controls. Reusing the session factory and deterministic verifier preserves the existing boundary.

## Consequences

The local model can build and reuse small text-table transformations with supplied test evidence. The read-only Finix worker can verify a table candidate without creating or deploying anything. Supplied tests and a valid receipt are not independent correctness, installation, or production evidence. External storage or spreadsheet export still requires its own existing permission and data handling path.

## Testing

Test-first cases cover registration, independent input, session ownership, duplicate canonical fixtures, mismatched expected output, different fixture evidence for an existing ID, strict fields, bounds, and no permission expansion. Real registered tool tests check creation, list, execution, and read-only verification; Finix receipt tests distinguish successful, malformed, and failed evidence. Bilingual initial routing tests cover requested table tools, forbidden, explanatory and persistent requests. A real model test is still required after qualification to measure model usage.
