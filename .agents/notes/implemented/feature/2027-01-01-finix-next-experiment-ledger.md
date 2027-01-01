# Agent Note: bounded Finix next-experiment ledger

Status: implemented

English | [中文](2027-01-01-finix-next-experiment-ledger.zh.md)

## Problem

A persistent approved initiative returned ideas every cycle, but its next step was only prose. Repeating proposals could leave no durable indication of what it was actually investigating. An exhausted recoverable local inference failure also parked that initiative indefinitely.

## Decision

Keep the existing owner-authorized proactivity scheduler and add one typed next experiment per initiative. Derive its stable ID from the host occurrence and owner revision, accept only a validated material proposal, and persist the bounded title, next test, attempt count and state alongside history. A pending experiment is inert data; a separate structured review requests only the already permitted aggregate reads/pure tests. The Host accepts observations only for the exact pending ID with an actual successful current-cycle admitted tool receipt. This is not evidence of independent verification or deployment. With no material evidence after three completed cycles it becomes blocked; the next cycle may propose a distinct useful experiment. Pause, cancellation and owner steering win over late results, and only the exact owner's list exposes the current experiment. Material observed or blocked outcomes reuse the existing durable notice path.

After bounded backoff and exhausted retries, only already-authorized recurring Finix work with a transient local timeout, connection or limit failure may skip to the next future cadence. Preserve the failed receipt and mark a current experiment blocked without inventing completion. The exact failed occurrence, owner scope and revision must still match. Disabled, refusal, context, install, memory, abort, ordinary effect-bearing or paused/cancelled work is not revived. No new scheduler, permissions, shell, external connector, installation or autonomous publication is added.

## Alternatives considered

A second queue would duplicate the owner and priority invariants. Treating a model assertion or a completed tool call as a successful implementation would misrepresent the evidence. Repeating all failures forever would waste resources and disregard explicit user stops; parking all recoverable standing work contradicts its approved recurrence.

## Consequences

The owner can track one bounded next experiment across restarts. A valid observation requires current tool evidence, and a bounded failure can advance only the already approved recurring schedule. This change does not prove that a production initiative has run or authorized further actions.

## Testing

The isolated tests cover a pure three-attempt transition, cold ledger load, exact current-cycle review receipt, actual background executor schema/allowed-tool boundary with a scripted child, two goals and owner isolation, late pause/cancel/steer, material notice deduplication, transient exhausted failure rearm and rejection of ordinary/disabled/paused/stale recovery. No real owner task was activated. Real model-driven sustained work still requires separate qualification after installation.
