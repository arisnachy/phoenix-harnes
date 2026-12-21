# Agent Note: Native MiniMax audio and shot continuity

Status: implemented

English | [中文](2026-12-20-minimax-native-continuity.zh.md)

## Problem

Sending the full screenplay to every shot repeats actions and reveals later dialogue early. Replacing the rendered audio with a Windows voice discards native ambience, effects and music and separates voices from the characters' mouths.

## Decision

A multi-shot production sends only the current scene and its exact dialogue to MiniMax. The cast image remains a visual reference; the preceding shot's last retained frame conditions frame zero of the next shot. The assembler trims the native stereo soundtrack on the same timeline as the video. Explicit single-shot WAV guidance remains separate.

## Consequences

Old production caches use a separate key and are not reused or deleted. There is no automatic speech-provider fallback. Native speech accuracy, music continuity and visible mouth alignment still depend on the model; validate by rendering and watching adjacent shots.

## Alternatives considered

**Dub after rendering.** This loses MiniMax’s native voice and sound alignment. **Send every line to every shot.** This produces early or repeated dialogue.
