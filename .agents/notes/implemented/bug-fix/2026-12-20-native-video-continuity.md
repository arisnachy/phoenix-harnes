# Agent Note: Finish local episodes and separate H3 dialogue

Status: implemented

English | [中文](2026-12-20-native-video-continuity.zh.md)

## Problem

A pending episode returned control to the model between rendered shots. A short Spanish instruction to render an intro did not offer the local video tool, and English recovery messages could then seed English narration. The native video model also spoke parts of stage directions that were mixed with dialogue in the old prompt.

## Decision

Finish the authorized series plan inside one cancellable tool call, persisting each successful shot before advancing. Retry a narrowly classified transient operating-system failure once and reject stalled progress. Respect cancellation and all existing GPU and tool permissions. Recognize explicit intro rendering without admitting generic follow-ups or informational questions. Keep the current human language for local tool recovery and brief Spanish follow-ups.

Require separate internal native-audio directions for new spoken plans. Compile the literal words into MiniMax H3 dialogue tags and keep camera direction, ambience and score separate. Save the audio directions with the episode. Legacy plans resume with their existing prompt, preserving already rendered shots. Explicit WAV and non-hybrid routes do not use the new directions.

## Alternatives considered

Blind retries can repeat a render or obscure an actual block. Rewriting every saved plan would orphan cached clips. Dubbing would replace MiniMax's voice and could desynchronize lips. None of these is used.

## Consequences

On the local RTX 3060, a two-shot test resumed only the failed shot after an injected transient error. A controlled comparison of the same eleven-second shot, seed, reference and native voice removed extraneous speech with the structured prompt. This verifies the tested shot, not guaranteed verbatim speech for every generation. Long jobs still respect the tool deadline and resume from saved progress; this change does not add a scheduler.
