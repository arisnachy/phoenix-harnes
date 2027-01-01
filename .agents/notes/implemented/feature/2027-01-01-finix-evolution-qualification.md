# Agent Note: repeatable local Finix evolution qualification

Status: implemented

English | [中文](2027-01-01-finix-evolution-qualification.zh.md)

## Problem

An isolated model run exposed a real observation-length contract mismatch, but its temporary test script could not be repeated reliably on other installations or models. A self-reported success is insufficient evidence of an actual experiment.

## Decision

Offer an explicit, local-only developer QA command. Resolve the active model from the Phoenix proxy without naming a model family. Require the exact healthy Desktop revision, an idle updater and no active conversation before model requests; poll the foreground guard during inference and abort on a change. Use only literal loopback origins, no redirects, bounded native tool calls and the real pure numeric verifier, with three declared and three independent synthetic fixtures. Create a fresh isolated JSON ledger; run the native initiative executor through a deliberately narrow QA child adapter, reopen the ledger between two occurrences, qualify only the same ID with current successful evidence, then cancel the isolated task. The output retains aggregate test evidence, not model reasoning or chat text.

## Alternatives considered

A mocked model alone would miss provider/schema behavior. Starting an actual production initiative would confuse an isolated QA result with a user-approved recurring task. Hardcoding the currently installed model or reusing its ledger would reduce reproducibility and risk unrelated state.

## Consequences

The same explicit qualification can be rerun on compatible local models without a subscription, production task activation or broadened tool scope. A qualified result tests the isolated transport and native executor, not the production child driver, a continuous autonomous workload, or deployment. A future physical production qualification requires its own approved scope.

## Testing

The test runner covers loopback-only selection, actual independent cases, model-change refusal, no reasoning retention, real native engine with scripted transport, cold ledger, missing evidence, exact installed revision and foreground preemption. Use `pnpm test:finix:evolution` to run without a service. For the real selected model, invoke `pnpm qa:finix:evolution --help` first and pass the exact installed SHA, local origins, Desktop state directory, existing isolated output parent and explicit execute flag. Only run when resources and the owner are available.
