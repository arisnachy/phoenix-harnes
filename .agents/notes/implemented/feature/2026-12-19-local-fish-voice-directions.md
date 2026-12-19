# Agent Note: Local Fish S2 voice directions

Status: implemented

## Problem

Local speech needs expressive directions without exposing engine markup in chat, while leaving text-only chat and cloud speech unchanged.

## Decision

The opt-in Fish S2 provider accepts one documented cue per phrase and rejects arbitrary cue markup. Keep cues separate from spoken text and visible chat. Route speech with an explicit cue only to a provider that supports it, and return an unavailable result rather than silently dropping the cue. The verified voice-matched laugh is played as a separate event; the remaining phrase is synthesized normally.

## Alternatives considered

- Read emotion tags as text or accept arbitrary engine markup: this can speak the tags aloud and makes provider behavior unpredictable.
- Default to Fish or use cloud speech for unavailable expressions: both would change provider selection without an explicit opt-in.

## Consequences

The package ships a standalone Node worker, but the model, private speaker reference, generated laugh and profile remain outside the repository. The provider verifies installed assets before playback and does not change the chat model. Expression labels are supported inputs, not guarantees of perceptual quality. The verified Windows CPU synthesis does not establish live-conversation latency.
