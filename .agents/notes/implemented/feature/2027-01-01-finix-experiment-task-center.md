# Agent Note: visible Finix next experiments

Status: implemented

English | [中文](2027-01-01-finix-experiment-task-center.zh.md)

## Problem

The existing task workspace showed recurring executions, but omitted the durable next experiment. Its browser projection also advertised Edit and Run now for initiative and restricted video tasks whose engine rejects ordinary updates.

## Decision

Keep the single authenticated task workspace and scheduler. Project only the current visible initiative marker and the bounded title, next test, state and attempt count of its current owner revision. Discard superseded or terminal task experiments, concealed tasks and internal identity or guidance fields. Prevent ordinary editing and run-now affordances for restricted scope; keep existing pause, resume and cancel controls. The client independently validates bounded experiment metadata and treats malformed optional data as absent rather than breaking the task list. Present a readable themed card for pending, observed and blocked states, with truthful paused and failed schedule labels. Observed does not mean a change was installed. No new scheduler, request permission, data access or automation activation is introduced.

## Alternatives considered

A separate dashboard would duplicate task history and controls. A raw tool receipt would expose unrelated internal metadata and fail to make the next concrete test readable. Editing the approved initiative through an ordinary task form would contradict its owner-scoped lifecycle.

## Consequences

The existing workspace now displays the current experiment without expanding the user's approved scope. A blocked or paused experiment remains visible but cannot be run or edited through an ordinary task form. Observed remains an evidence state, not a deployed fix.

## Testing

The actual task RPC is exercised against an isolated memory ledger with a real scheduled occurrence, pause, owner steering, cancellation, concealed task and ordinary task controls. Browser component tests check pending, observed and blocked presentation, malformed metadata, honest scheduling labels and absence of restricted edit/run-now controls. No production task was started. A keyless Chromium test now verifies the four cards in two rows on a wide viewport, mobile single-column layout without horizontal overflow, readable 44-pixel-or-larger tabs, scroll to controls and absence of edit affordances. Rollout requires separate qualification.
