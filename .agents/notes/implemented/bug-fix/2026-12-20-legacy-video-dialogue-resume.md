# Agent Note: Verify dialogue when resuming old video episodes

Status: implemented

English | [中文](2026-12-20-legacy-video-dialogue-resume.zh.md)

## Problem

Saved MiniMax episodes with dialogue can predate the native audio directions required for dialogue verification. Resuming one can generate or return an unverified video even when new plans reject the same missing field.

## Decision

The episode status and resume path check saved dialogue for native audio directions before offering prior output or starting a renderer. A repair supplies explicit native audio directions on resume, keeps the existing cast, scenes and dialogue, and restarts verified progress with a new output identity.

## Alternatives considered

**Assume a default language or reuse earlier shots.** That guesses the requested voice or accepts speech the native verifier did not check.

## Consequences

An unverified legacy result remains on disk but is not returned as a verified render. Only episodes with spoken dialogue and missing directions require the upgrade. The dialogue verifier is not a lip-sync or visual-quality check.
