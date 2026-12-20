# Agent Note: Named local character references for series

Status: implemented

English | [中文](2026-12-20-series-character-references.zh.md)

## Problem

One cast image and a text description are useful for continuity, but they do not give an episode a stable way to request a named character and reuse the same exact reference when the conversation changes.

## Decision

Keep named cast references in the series workspace alongside its existing cast, not in chat memory. A first registration atomically commits the character metadata and an immutable PNG using bytes returned by the trusted local image renderer. Stable identity is scoped to the authorized workspace and series. Lookup by case-insensitive name, alias, or ID never opens a model-supplied path. A size bound and an exact fingerprint protect the saved bytes before reuse. Refuse conflicting registrations instead of silently replacing the reference.

## Alternatives considered

An absolute path exposed to chat invites accidental access outside the selected workspace. Recovering the reference from a prompt or regenerating it each episode loses the approved visual identity. A second cross-workspace catalog would make ownership and removal unclear.

## Consequences

The local image tool requires the current user to identify a series and a character and explicitly request saving or reusing the reference. It dispatches to local Qwen only and does not accept profile or attached photos through this route. An episode stores up to two character selectors; each render resolves the same exact PNGs, including after a process restart. MiniMax keeps the cast anchor and prior-shot keyframe as separate inputs. The file identity is deterministic; appearance and audio still need visual and listening checks. Nightly scheduling is not part of this change.
