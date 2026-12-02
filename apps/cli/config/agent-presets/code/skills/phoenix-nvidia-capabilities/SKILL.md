---
name: phoenix-nvidia-capabilities
description: Use for NVIDIA verified skills, OpenShell sandbox validation, CUDA-X data acceleration, RAPIDS cuDF/cuVS, NeMo Retriever, Dynamo, TensorRT and GPU-aware workloads in PHOENIX.
---

# NVIDIA capability bridge

Kira remains the orchestrator; HARDNESS retains authorization and tool execution; GNOSIS discovers capabilities; ORION retains model and resource admission; Finix reports observed activity. This workflow grants no permissions and creates no parallel agent.

- For NVIDIA tasks, inspect existing tool inventory first. If the launcher is available, use the authorized shell to run `dsh nvidia doctor`. Missing optional tools are not failures of PHOENIX. Do not install drivers, packages, or start services without explicit approval.
- For signed upstream skills, use the official NVIDIA/skills repository and the documented OMS verifier. Obtain the publisher certificate and its SHA-256 pin through a trusted independent channel; ask for approval before installing. `dsh nvidia verify SKILL_DIR CERT SHA256` checks the complete directory. `dsh nvidia install SKILL_DIR CERT SHA256` installs without rewriting or overwriting. A signature verifies integrity, not safe behavior; review skill card and scan evidence first. Reverify before relying on an externally modified skill.
- For GPU analytics, reserve resources through existing admission policy, then `dsh nvidia data-probe` performs small real cuDF and cuVS operations in the active Python environment. On Windows this may require a separately authorized WSL2 environment. Prefer current CPU tools if unavailable, insufficient memory or slower. A smoke pass does not authorize clinical uploads or guarantee production throughput.
- OpenShell is optional. For an existing explicitly authorized sandbox, `dsh nvidia sandbox-probe NAME` checks reachability and a fixed echo command. Do not equate execution success with verified network/file confinement; require allow/deny tests of the effective policy before treating it as a security boundary. Never fall back to unconfined execution when confinement is required.
- NeMo Retriever, TensorRT, Dynamo and cuOpt: use registered, validated integrations or the appropriate official skill where present. Treat instruction-only skills as guidance, not a running service. Do not claim automatic routing or acceleration without measured receipts. Keep existing CPU/local/cloud paths intact.
- Record actual elapsed time, device, backend, failures and fallback in the existing mission evidence; do not invent telemetry, tokens/sec or performance gains. Keep patient data local unless separately authorized.

## Local service usage

For an operator-approved, already deployed loopback runtime, `dsh nvidia service-probe KIND ORIGIN` checks retriever/dynamo/tensorrt/cuopt endpoints. A successful health check is not an inference/optimization proof. NeMo Retriever supports actual reranking with `dsh nvidia rerank ORIGIN JSON_FILE`. Input is a workspace JSON file with model, query and passages; output is ordered indexes and logits, not rewritten documents. Keep private content local, use authorized shell and workspace only, and fall back to current retrieval if service fails. No cloud retry. Service and GPU probes and reranking record sanitized latest execution metadata under `$DSH_HOME/nvidia/last-receipt.json`; no queries, documents or tokens are persisted there. The settings panel does not yet consume it.

## Native model-facing discovery and dispatch

When available use `nvidia_discover` first; it reports configured/reachable services with task hints. For relevant research and memory use `nvidia_rerank` on existing candidate passages; for an independently justified local specialist inference use `nvidia_specialist_inference`; for an explicitly authorized constrained solver request use `nvidia_optimize_submit` and `nvidia_optimize_result`. These tools are registered through the existing scoped PHOENIX registry, not a new orchestrator. Do not demand the user name NVIDIA when its tool fits the task. Prefer the existing equivalent tool if the NVIDIA service is disabled, busy, unavailable or offers no expected benefit. Never silently switch the main model. Validate rankings and solver constraints, never interpret a probe or request ID as proof of a completed operation. No external service installation or private data transfer by implication.
