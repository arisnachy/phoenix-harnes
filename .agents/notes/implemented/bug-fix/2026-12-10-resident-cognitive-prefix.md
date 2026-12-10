# Agent Note: Resident cognitive prefix across local turns

Status: implemented

## Problem

A greeting can suppress runtime context and select a different system prompt from an ordinary follow-up. Even with Ollama resident, this changes the model-visible prefix. The desktop report showed a first-token latency of 124 seconds followed by another slow turn. In a direct CPU Ollama experiment, 3,409 of 3,439 input tokens were reused on the second turn with a first-token latency of 1.586 seconds. The synthetic experiment does not certify the desktop path.

## Decision

Local social and task turns use the same admission criterion for full instructions and retain the authorized runtime context from the first turn. When the resident window cannot fit the full instructions, the initial native-discovery path uses the same compact presentation rather than making a second presentation choice from a greeting classifier. The ordinary tool discovery and execution permissions remain scoped; initial requests do not eagerly enlarge the tool schema budget. Trusted attributed runtime snapshots participate in the existing bounded conversation-history preservation check; unrelated control and tool traces retain their existing safeguards. The journal remains authoritative, and changed runtime context or permissions are refreshed rather than frozen for caching.

## Alternatives considered

**Extend the greeting regex.** Rejected because an unrecognized conversational variation would still change the cognitive presentation.

**Omit the user profile and instructions for speed.** Rejected because it changes the intended model input and creates a different prefix for subsequent requests.

**Pin stale context or force all tool schemas into a resident window.** Rejected because context freshness, authorization and actual memory admission remain authoritative.

## Consequences

Stable local conversations can reuse an unchanged prefix, but the engine still controls actual KV reuse. The first complete prefill costs computation. The existing model residency warmup is not evidence of a populated cognitive cache. Native template changes, real permission changes, model eviction, context growth and dynamic snapshots can still invalidate cached tokens. Real desktop measurements are necessary before asserting a latency improvement.
