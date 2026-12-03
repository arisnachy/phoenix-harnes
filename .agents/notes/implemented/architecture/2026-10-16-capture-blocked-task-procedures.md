# Agent Note: Learn from incomplete missions without pretending they succeeded

Status: implemented

English | [中文](2026-10-16-capture-blocked-task-procedures.zh.md)

## Problem

Phoenix already persisted verified procedures on `goal/change: complete`, but discarded the workflow trace when a goal blocked. For complex browser workflows this lost the only evidence of partial navigation and tool choices, forcing repeated cold starts.

## Decision

The procedural learning listener now records a bounded, argument-free *candidate* at `goal/change: block` with the actual task trigger, provenance and an explicit incomplete-outcome warning. The working trace remains available for a later genuine verified completion. A blocked procedure is not promoted to an active automatically reusable recipe, does not infer private subjective survey answers, and carries no URL tokens, personal fields or secrets from raw tool arguments. A later verified completion remains the promotion authority.

Users can explicitly teach a safe repeatable routine using existing `memory_teach`; for the actual survey, filling the same fields in future must rely on their authored responses, their general authorization and fresh verified site state, not synthetic testimony.

## Alternatives considered

Promoting a blocked trace directly into an active reusable procedure was rejected because the underlying task has not been verified as complete; the trace remains a candidate until a later genuine completion.

## Consequences

Blocked work can retain bounded learning evidence without being represented as success or carrying raw arguments, credentials, personal fields, or URL tokens. Reuse still depends on authored responses, general authorization, and fresh site state.
