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

The dedicated local Ollama sidecar uses loopback 127.0.0.1:11449 and an
already provisioned qwen2.5:1.5b. On Windows the host starts it on demand
only when a summary is requested and the port explicitly refuses a
connection. It reuses a healthy existing sidecar without taking ownership.
The host-owned process is stopped when the last agent-loop owner disposes;
unexpected exits recover on a later summary after a bounded cooldown.
Use PHOENIX_LOCAL_SUMMARY_MODELS for an existing absolute dedicated models
directory, or the default ~/.phoenix/local-summary/models (the previously
provisioned ~/p/phoenix-finix-summary-cpu-lab/models is also recognized).
No model is downloaded and no cloud provider is contacted. Missing executable
or model, an incompatible listener, or a slow sidecar simply skips summaries
without stopping or modifying main inference. CPU-only settings apply to
the sidecar, not to Strata or the user's ordinary Ollama service.

While the provider is preparing the first model step, the optional sidecar can
publish an explicitly labeled initial focus based on a bounded, non-sensitive
public user objective. It is not a progress claim or a private reasoning trace.
The local model's later validated progress can replace it. Spanish updates
use a compact generated topic, with optional natural phrasing only when it
matches the validated topic. Two distinct source concepts are required, with
accent and close technical cognate tolerance. A topic is not a completed
action; unsafe, private, generic or verbatim reasoning content remains hidden. A summary-only event
is rendered beside the mascot without creating an empty message row, and the
latest safe update remains visible for the active turn. Do not publish a delayed
result after the model step finishes or is canceled.

The local token-usage diagnostics store only numeric attempt, rejection,
unavailability, cancellation, visibility and timing counters for this pathway.
They never store the summary input or private reasoning contents.

Only validated public summaries are included in the conversation transcript.
Internal reasoning is not displayed in the status card. The card expires
stale text and does not turn a speculative thought into a claim that a tool
or external operation has already succeeded.
