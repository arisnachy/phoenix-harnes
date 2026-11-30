# Agent Note: Select installed Phoenix Local artifacts in the chat menu

Status: implemented

English | [中文](2026-11-23-phoenix-local-installed-selector.zh.md)

## Problem

The generic local adapter row hides actual installed models and forces users into Settings to switch between them.

## Decision

Project the Host inventory into concrete local rows. Verify and activate the chosen artifact through the local Host remote with an installed-only flag, never downloading weights implicitly. The stable local adapter remains the wire route. Use the official product emblem for the group and packaged family marks for local models.

## Alternatives considered

**Expose uninstalled catalog models.** Rejected because selecting a model from chat must not initiate a download.

**Independent runtime per session.** Deferred because the existing local runtime is a shared Host service and GGUF processes have a single lifecycle owner.

## Consequences

The chat picker displays the active model and installed alternatives without navigating to Settings. Local runtime selection remains shared across sessions. Cloud selection behavior is unchanged.

The local proxy bounds admission at the shared Host boundary. A queued turn must still target the selected model when it is admitted. A lifetime lease protects the model while forwarding. Disconnecting removes queued work and aborts stream forwarding. See [the local inference performance notes](../../../../docs/phoenix-local-adaptive-acceleration.md).
