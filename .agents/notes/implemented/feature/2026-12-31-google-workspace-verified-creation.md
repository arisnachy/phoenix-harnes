# Agent Note: verified private Workspace creation

Status: implemented

English | [中文](2026-12-31-google-workspace-verified-creation.zh.md)

## Problem

Dedicated Workspace readers made private documents accessible, but plain document creation still lacked a native editorial representation. Calendar creation accepted a successful HTTP status even without a matching event identity and time, so a later reminder could attach to a nonexistent appointment.

## Decision

The native Docs creation tool accepts bounded semantic text paragraphs and one of four purpose-specific themes. A pinned native Google Workspace transaction creates a single owner-only document under the verified private My Drive root, checks ownership, writes native typography and paragraph styles, and reads exact text and styles back. The existing complete user review governs the external mutation, and uncertain results never trigger another creation automatically. Images, charts, tables, and visual fidelity require a separate qualified rich-artifact path.

Calendar creation validates explicit-offset RFC3339 start and end with a real calendar date and positive interval before dispatch; success requires the exact confirmed event identity, title, and equivalent instants in the receipt. Transport loss, HTTP 5xx and inconclusive receipts are uncertain writes, not evidence to blindly retry. The existing approval gate remains intact. Linking a confirmed event to a durable owner notification is a subsequent step, not a claim made by this receipt.

## Alternatives considered

**Return styled Markdown as a cloud document.** Rejected because an editable native Google document must have real paragraph styles and verified content rather than a text rendering claim.

**Treat HTTP success as an appointment confirmation.** Rejected because neither a missing event identifier nor a mismatched date is a reliable foundation for follow-up.

## Consequences

A successful creation has a bounded, checked result without changing existing files, sharing them, or inventing appointment evidence. Uncertainty remains visible so PHOENIX can reconcile before another write. The qualified local implementation does not claim visual review, native chart import, or automatic appointment reminders.

## Testing

Synthetic broker, registry, OAuth, and native reminder regressions cover the private document transaction and its readback, invalid calendars, contradictory receipts, uncertain transport, denied writes, and tool discovery. No real user document or appointment is created by these tests.
