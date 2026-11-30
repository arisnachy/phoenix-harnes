# Agent Note: Ground Phoenix Local calls in the active request

Status: implemented

English | [中文](2026-11-30-phoenix-local-public-navigation.zh.md)

## Problem

A short request to open a known public website could expose general discovery tools before the browser. A local model could enter an unrelated connector workflow and keep pursuing it after tool results and progress reminders. The direct-call scheduler also accepted registered names that the model never received, including tools removed by local context fitting.

## Decision

Recognize standalone public website requests when an agent claims a human message. Present the authorized scoped browser for a known address, or public search followed by the browser for a website that needs resolution. Keep the latest human goal through plugin reminders and give local discovery concise instructions to use that goal.

Check every direct Phoenix Local tool call against the names offered for that generation. Pi-ai publishes its fitted tool names through request-local metadata. The loop records an actionable tool result for a missing name before registry dispatch or approval. Offered tools continue through the ordinary policy pipeline.

## Alternatives considered

**Rely on general prompt advice.** The browser schema needs to be usable on the first local request, and local models can emit names that are registered but absent from the request. The scheduler can reject those calls consistently across tool categories while leaving nested Code Mode dispatch and cloud routing on their existing paths.

## Consequences

The browser result or concrete blocker closes the focused sequence. Subsequent human requests select their own capabilities. Tests cover the scoped browser, search, permission restrictions, rejection before approval, later discovery, and the actual tool projection of the local adapter.
