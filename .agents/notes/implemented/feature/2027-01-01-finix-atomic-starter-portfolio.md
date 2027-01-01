# Agent Note: atomic reviewed Finix starter portfolio

Status: implemented

English | [中文](2027-01-01-finix-atomic-starter-portfolio.zh.md)

## Problem

The persistent Finix tool could start individually approved named initiatives, but a user with several continuing goals had to approve separate requests. Failure midway through a series could leave only part of the desired workload configured, and a plain request for an autonomous work portfolio did not expose the native tool on the first step.

## Decision

Add `start-portfolio` to the existing owner-scoped tool. It accepts one to four unique names, bounded goals, existing cadence, and explicit inert-draft flags. The authorized root conversation sees a single exact review with each goal, interval and draft setting. Subagents cannot start portfolios. Reuse task creation normalization under the ledger mutex and preflight each line into a private snapshot. Perform one atomic store commit only after all lines validate and fit the global four-active-initiative limit. An exact retry reuses tasks and histories; conflicting scopes, invalid fields and excess capacity never leave a partial portfolio. Individual steering, pause, resume, cancel, foreground priority and resource limits remain unchanged. Add a narrow positive bilingual portfolio route without treating explanatory, negated or financial portfolio requests as initiative setup.

## Alternatives considered

Issuing separate normal creates could leave partial activation and repeated approval prompts. A second scheduler would duplicate recovery, limits and permissions. Automatic activation of a generic portfolio would incorrectly infer owner-authorized goals. A single reviewed transaction on the existing engine preserves its invariants.

## Consequences

A model can propose user-specific lines such as personal assistance, environment, harness evolution and creative projects, but only the exact reviewed collection is scheduled. No actual work, external permissions, publication, installation or automatic model training is implied by the receipt. Existing single starts and all other task creation routes use the same normalization.

## Testing

Registered tool tests first showed that `start-portfolio` was unavailable and no grouped approval was presented. The corrected tests use a real JSON ledger restart, exact replay, capacity rejection, a forced store failure, one-save commit, approval denial, subagent refusal, and the existing sequential and owner-scope checks. Routing tests reproduce deferred discovery and prove first-step availability for explicit Spanish and English requests while excluding negations, explanations and investment portfolios. The broader autonomy and personal workflow tests pass.

The isolated full Web composition executes the registered native tool with a private memory ledger and observes a single Spanish approval in Chromium. Four short goals fit without scrolling; long goals scroll with buttons reachable in a 500 × 680 viewport. Both reviews are refused, leaving the ledger empty. Timer recommendation and remaining seconds are localized, and line breaks remain visible without duplicate justification. This test uses a prerecorded prior turn, not a live external model.

A subsequent natural request to Swift on the installed #2906 Host offered the native portfolio schema on the first step, but the model selected a separate generic human-required Ask. That synthetic session was cancelled without activation (zero scoped initiatives). The tool description now clarifies that start/start-portfolio themselves submit the native approval for a fully specified review, no work is saved until it succeeds, and a second Ask for the same authorization is unnecessary. The explicit approval hook and risk policy are unchanged. This prompt guidance is regression-tested; real model selection requires rechecking after installation.
