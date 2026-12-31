# Agent Note: named Finix initiative portfolio

Status: implemented

English | [中文](2026-12-31-finix-named-initiative-portfolio.zh.md)

## Problem

Finix could maintain only one standing initiative for all conversations. A second separately authorized goal was rejected. Its notice pump inspected the first scheduled initiative before checking whether a material result was pending.

## Decision

Extend the existing durable proactivity ledger with an optional literal, owner-approved initiative name. Legacy unnamed start retains singleton semantics. Named starts retain the existing visible approval with the exact name, objective, cadence and draft mode. At most four active initiatives may coexist, including paused or failed ones. The same owner, normalized name, goal, recurrence and draft scope are idempotent. The native list and status tools only expose initiatives belonging to the initiating conversation; ambiguous operations require one exact ID. Existing tools cannot grant additional permissions or create initiatives through ordinary scheduling RPCs.

The single serialized due-pass scheduler, foreground priority, resource admission, local model policy and private draft constraints remain unchanged. The notice pump considers pending material results before acquiring an exact owner lease, skips silent or previously acknowledged missions, and includes the name in the public receipt to distinguish identical wording across missions. It preserves the existing one-notice-per-call and draft integrity checks. A valid long result remains complete in the ledger; the bounded notice explicitly abbreviates it with a short fingerprint instead of dropping it or confusing distinct tails. An unavailable exact owner cannot block another authorized owner.

## Alternatives considered

**New agent scheduler per initiative.** This would create competing local inference and duplicated recovery state. Reuse the current serialized scheduler instead.

**Implicitly add goals to one task.** This could mix permissions and make steering ambiguous. Each new name and goal requires its own approval.

## Consequences

Named initiatives can be independently listed, paused, resumed, steered and cancelled, with persistent state and no new execution privileges. Tests cover a real temporary JSON ledger restart, four-task bound, explicit approvals, exact owner/ID, unrelated requests, serialized execution, and notice delivery. This does not certify continuous physical-device operation or permit automatic installation, external mutations or access to private user files.
