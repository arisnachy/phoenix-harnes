# Agent Note: keep the system resident observation alive after exhausted retries

Status: implemented

English | [中文](2027-01-01-resident-watch-rearm.zh.md)

## Problem

The durable retry ceiling is correct for an individual failed occurrence, but it also parked the system-owned Finix resident observation forever. Startup found the existing failed record and deliberately would not create a duplicate. A transient registry outage could therefore disable all future observations even after Windows and the Host recovered.

## Decision

Keep the bounded backoff and maximum attempts for the failed occurrence. After that backoff expires, permit only the system-owned, non-effectful resident observation with its interval and latest catch-up policy to re-arm at the first strictly future point of its existing cadence. The scheduler compares its current failed status, last failure identity and expected schedule inside the ledger mutex; a pause, cancel, replacement or changed receipt wins. Preserve every failure row and never record a fake completed occurrence.

The existing resident executor reads local aggregate runtime evidence without model calls or external mutation. The change does not re-arm email, a one-shot task, user work, drafts, or other effect-bearing operations after the retry ceiling. Existing manual-review and policy refusal behavior is unchanged.

## Alternatives considered

Creating a replacement resident task would lose the original history and override intentional cancellation. Unbounded retries would waste resources and repeatedly execute the same failed occurrence. Marking failure completed would misrepresent the evidence. Advancing the existing durable observation keeps its original cadence while separating an occurrence failure from the lifetime of the watch.

## Consequences

A resident diagnostic watch can resume on the next regular cycle after a transient failure and process restart, without a tight loop or duplicate watch. Recurring user tasks with exhausted retries retain their previous fail-closed behavior pending a separate design for owner-visible recovery. This does not certify continuous operation while the computer is off.

## Testing

A real memory-backed ProactivityEngine reproduces the exhausted failure, waits for backoff, re-arms and survives another engine creation, then executes exactly one future observation. Additional tests prove cancellation/pause wins, missed periods advance to a future cadence, and effect-bearing or ordinary recurring tasks remain failed.
