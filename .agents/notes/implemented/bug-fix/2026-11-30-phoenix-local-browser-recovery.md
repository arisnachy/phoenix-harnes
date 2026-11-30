# Agent Note: Execute known Phoenix Local navigation through the Host

Status: implemented

English | [中文](2026-11-30-phoenix-local-browser-recovery.zh.md)

## Problem

A user on stable asked whether Phoenix could navigate to Listín Diario. The phrase missed the previously supported imperative and spent a local model request before any browser call. A following standalone greeting also carried the failed task in its model-facing conversation tail.

## Decision

Recognize polite standalone navigation in Spanish and English. For a known URL on the focused Phoenix Local browser path, use the ordinary scoped scheduler after the step policy decision. Report success only from a verified connector receipt for the requested URL. An unavailable browser yields a concrete blocker and the known address. Keep the model-driven discovery path for unresolved sites and mixed tasks.

Keep built-in guidance compact whenever native tool discovery is available, including on models with a wide declared context. Restore domain guidance as its tools are offered and retain custom policy.

For Ollama models whose discovery metadata explicitly lists completion without native tools, send a bounded JSON Schema for compatible offered calls. Validate the complete envelope and each argument object before producing ordinary tool-call events. Models with native or unknown capability retain the native transport.

Use the existing logged conversational-tail projection to send only the current human message on an exact standalone local greeting.

The Kira Max preset provides an authored local persona at the resolved request route. It remains compact when the full persona changes. Native discovery defers unoffered built-in team, goal, filesystem, and Windows playbooks, restoring them for relevant requests or tools. The recorded 12,288-token route exposed the failure of recognizing the full persona by its opening phrase.

## Alternatives considered

**Add more instructions to the local prompt.** Even a correct focused schema still requires a model round trip and depends on function-calling support for an exact operation already determined by the human request.

## Consequences

Known public navigation can run with no model adapter. Browser restrictions, approval hooks, cancellation and conversation ownership apply on the ordinary tool path. Navigation and greeting behavior are covered by assembled AgentLoop tests.
