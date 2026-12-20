# Agent Note: Named local character references for series

Status: proposed

English | [中文](2026-12-20-series-character-references.zh.md)

## Problem

One cast image and a text description are useful for continuity, but they do not give an episode a stable way to request a named character and reuse the same exact reference when the conversation changes.

## Decision

Keep named cast references in the series workspace alongside its existing cast, not in chat memory. A first registration atomically commits the character metadata and an immutable PNG using bytes returned by the trusted local image renderer. Stable identity is scoped to the authorized workspace and series. Lookup by case-insensitive name, alias, or ID never opens a model-supplied path. A size bound and an exact fingerprint protect the saved bytes before reuse. Refuse conflicting registrations instead of silently replacing the reference.

## Alternatives considered

An absolute path exposed to chat invites accidental access outside the selected workspace. Recovering the reference from a prompt or regenerating it each episode loses the approved visual identity. A second cross-workspace catalog would make ownership and removal unclear.

## Consequences

The local image tool accepts explicit naming of a series and character in the current human request, requires a PHOENIX Local session, and dispatches to local Qwen without fallback. Saving uses fresh Qwen output, not a profile or attached photo. Reusing forwards the exact stored PNG to Qwen; fixture tests cover the dispatch, not real GPU quality. Episode rendering is unchanged: it still needs to resolve a shot's named cast to bytes before building MiniMax references. Keep the existing cast anchor as the default for legacy productions. A full local test must generate a new reference, reopen the series and reuse it with a clean session. Work from a single host writer per series; multi-process registration and moving a workspace require explicit coordination.
