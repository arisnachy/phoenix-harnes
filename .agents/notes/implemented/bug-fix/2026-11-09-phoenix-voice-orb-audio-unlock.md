# Agent Note: PHOENIX voice control: inline orb and native playback recovery

Status: implemented

English | [中文](2026-11-09-phoenix-voice-orb-audio-unlock.zh.md)

## Problem
The 158px floating Kira portrait was absolutely positioned above the composer, where it could overlap the latest user bubble. Independently, a browser refusing HTMLAudioElement.play() during an authorized Codex WebRTC response left no in-chat user gesture for resuming audio. An upstream Quicksilver v2 refusal or a post-connect `usage_check_failed` service rejection is a distinct server capability error and cannot be corrected by a visual change.

## Decision
The persistent composer microphone is the single control for starting/stopping voice, now containing a 34px PHOENIX emblem with listening/speaking states. A passive analyser samples the existing input or output MediaStream for scale animation without connecting any node to the speaker output. There is no portrait overlay, extra microphone, or audio stream substitution. A rejected browser play promise publishes a blocked state and reveals a small **Activar sonido** action, which retries play synchronously on the user's click. Post-connect terminal service errors close the voice session and expose a safe error code in the existing Codex failure/retry UI; the consent-gated Kokoro/browser fallback remains unchanged.

## Alternatives considered

Keeping the large portrait above the composer was rejected because it can cover the latest user bubble. Replacing the existing media stream or adding another microphone was rejected because the same authorized input/output streams already provide the voice interaction; a blocked browser play still requires a user gesture.

## Consequences

The composer keeps one compact voice control and exposes a user-triggered recovery action when browser playback is blocked. This does not fix upstream service capability failures or bypass browser autoplay policy.

## Verification
Focused composer tests must assert that the orb stays inside the microphone in inactive/listening states and that no floating avatar renders. Native voice tests must exercise blocked playback, the user-triggered retry, continued authorized speech, and the original input/response cancellation gates. Native Codex availability still requires a live authenticated installation and browser microphone/WebRTC check.
