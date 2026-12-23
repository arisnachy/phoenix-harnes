# Finix: optional local progress summaries

Finix can show a short, generated description of its current reasoning focus
beside its avatar during local-model turns. This is a public progress summary,
not a transcript of internal reasoning or a claim that a tool has run.

The feature is opt-in and off by default. In the existing agent-loop user
settings section, set:
```yaml
agent-loop:
  localReasoningSummary: true
```

The settings provider persists this user preference independently of the
application version. Turning it off suppresses new summaries immediately at
the next model call.

The dedicated local Ollama sidecar must already be running on loopback,
127.0.0.1:11449, with qwen2.5:1.5b installed. This feature does not install or
download that model, does not contact an external provider, and asks the
sidecar for CPU-only inference. Do not expose this port on the network or
point it at a remote host. For a dedicated service, set OLLAMA_HOST to
127.0.0.1:11449 in that service's environment before launching Ollama using
its official executable. The service should be started by the operator's
normal local startup management. The feature checks for model availability
without blocking the main response; if the service is missing or slow, no
summary is produced. Existing tools and model output are unaffected.

Only validated public summaries are included in the conversation transcript.
Internal reasoning is not displayed in the status card. The card expires
stale text and does not turn a speculative thought into a claim that a tool
or external operation has already succeeded.
