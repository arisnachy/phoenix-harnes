# Agent Note: Durable MiniMax episode resumption

Status: implemented

English | [中文](2026-12-20-minimax-episode-resume.zh.md)

## Problem

A long video can outlive its chat turn. Reconstructing or silently changing its prompts, shot descriptions and dialogue after a restart can generate a different story and miss the existing rendered shots.

## Decision

The local MiniMax tools keep one workspace ledger for each series slug and episode number. The initial submission pins the exact storyboard, duration, per-shot dialogue and the series cast. A resumed call reloads the same render arguments without reconstructing them from chat, invokes the existing bounded MiniMax producer, and reuses its cast and shot cache. A status call reads only ledger and output files. A completed call returns the same MP4 path without another render.

## Alternatives considered

Continuing from conversation summaries can lose detail or change plan identity. Using the schedule subsystem as a render queue would make delivery and render recovery ambiguous. The durable job can be scheduled separately; this change does not create timers or background work.

## Consequences

The ledger remains in the authorized workspace, validates local artifact paths, and rejects conflicting replacements for the same episode. Existing episode receipts keep their original format and are not interpreted as complete render plans because they lack the full storyboard. The first submission for an older episode may recreate its receipt but can still reuse compatible render cache files. A saved cast and verified MP4 prove identity and output presence, not semantic continuity or audiovisual quality.
