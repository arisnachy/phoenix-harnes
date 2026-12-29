# PHOENIX Mobile access

English | [中文](README.zh.md)

The Web Host owns one private mobile gateway. The package exposes the authenticated pairing, session-scoped command, inert visual projection and local speech transports; it does not expose arbitrary Host or Android execution. The signed APK, manifest and local ASR/TTS workers are explicit publication artifacts. The owner must enable a LAN or private Tailscale address; it never listens publicly by default. TLS is pinned by the QR invitation. The invitation is single-use, pending authorization expires after five minutes, and signed commands are scoped to a confirmed device, workspace and session.

## Model Experience

### Paired user message

#### What the model sees

A paired device uses the existing conversation route through `chat.send` and `session.read`. The user content is submitted through `createUserMessage`. Messages and explicitly public progress summaries, scoped attachments and nonexecutable charts are projected; raw reasoning, tool arguments and private device data are not transmitted. Voice needs a configured local ASR/TTS runtime and user-granted Android microphone permission. The gateway has no direct prompt section and does not add hidden model instructions.

#### Token effect

Only the ordinary submitted user message (or recognized voice transcript) enters the model context and consumes tokens; display-only chart projection and connection status do not.

#### KV Cache effect

No direct cache invalidation: the existing agent session receives a normal user message, using its current provider and conversation context.

## Known Limitations and Deferred Work

- The current Android voice call uses foreground automatic speech endpointing and speaker routing after permission; microphone mute and barge-in cancel playback. Full-duplex incremental speech from live model text and phone audio quality still require qualification.
- The Android updater checks STABLE and immutable signed packages in the foreground, verifies the exact installed signing certificate, and asks Android to install; it never sideloads silently.
- A confirmed device is scoped to one session; automatic new-session recovery after the owner deletes that conversation is pending.
- The gateway is deliberately disabled until the owner activates it; private overlay configuration, owner confirmation and revocation are explicit. Reconnection after Host restart may require a fresh invitation.
- Native charts support bounded inert numeric data and tables; other Desktop artifact renderers require their own safe mobile projection.
- No shell, unbounded device permissions, public forwarding or background microphone capture is supported.
