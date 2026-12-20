# Agent Note: MiniMax voice guidance from a local WAV

Status: implemented

English | [中文](2026-12-20-minimax-guided-wav.zh.md)

## Problem

Replacing the generated soundtrack after MiniMax renders a shot cannot make the already-rendered lips follow that soundtrack.

## Decision

An explicitly named local PCM WAV is an opt-in input for a single MiniMax H3 hybrid shot of five to fifteen seconds. The verified worker pads the soundtrack with silence to the frame grid, conditions MiniMax at frame zero, and exports the same guide. A request without a guide follows the existing path.

## Alternatives considered

Replacing the voice after generation preserves the exact words but cannot drive mouth motion. A separate lip-sync model adds a dependency, another GPU pass, and a different quality envelope.

## Consequences

The input is bounded to a WAV in the active workspace root explicitly named by the user. A guide that would truncate the voice is rejected. Delivery of the requested soundtrack is deterministic; visible syllable-level alignment is model-dependent. Verify the graph, cancellation, and a rendered clip rather than promising perfect synchronization.
