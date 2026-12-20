# Agent Note: Localized native video progress

Status: implemented

English | [中文](2026-12-20-local-video-progress-locale.zh.md)

## Problem

The model can switch to English in intermediate commentary after a MiniMax tool result, even when the request establishes Spanish as the visible language.

## Decision

After a native video receipt within the same turn, the chat defers model commentary while classifying the next step. A step that only continues native video operations is represented by localized tool activity rather than free-form commentary. A final response or a different operation keeps its normal transcript rendering.

## Alternatives considered

**Ask the model again to speak the configured language.** The failing request already contains that instruction. A second instruction does not give the interface a deterministic progress label.

## Consequences

Video status checks and generation have localized labels based on actual tool state. The model's recorded output, MiniMax inputs, video playback and final reply are unchanged.
