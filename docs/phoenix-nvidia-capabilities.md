# Optional NVIDIA capabilities

This additive bridge uses the existing launcher and dedicated managed NVIDIA root; no normal boot side effects, new dependencies, drivers or services. Existing model providers, sandbox, GNOSIS, HARDNESS and ORION remain unchanged.

Commands: `dsh nvidia doctor`, `dsh nvidia verify SKILL_DIR CERT SHA256`, `dsh nvidia install SKILL_DIR CERT SHA256`, `dsh nvidia data-probe`, `dsh nvidia sandbox-probe NAME`.

Use the official [NVIDIA skill signing instructions](https://docs.nvidia.com/skills/signing-agent-skills). Install model-signing separately in an approved environment; supply a publisher certificate and independently approved SHA-256 pin. Never obtain the pin from the same untrusted bundle. The bridge checks all files without ignore-unsigned-files, stages and rechecks the exact copy, refuses overwrite, and does not grant execution authority. Review scan/skill card, and reverify before use after changes. The signature is not a security review.

Data-probe runs actual tiny cuDF and cuVS operations using the active Python executable. It reports failures and measured elapsed time, not speedup estimates. NVIDIA-smi reports actual device memory in MiB; CLI presence alone is not a usable runtime. OpenShell probe only reaches and executes a fixed echo in an existing named sandbox; it does not establish effective security policies. No automatic fallback to an unconfined sandbox.

Scope of this increment: CLI bridge, native standard/code skill, direct tests. Remaining: managed upstream catalog synchronization and ongoing verification at skill dispatch; native OpenShell runtime policy adapter; production data/retrieval backends and resource leases; TensorRT/Dynamo/cuOpt service adapters; telemetry integration and hardware/Windows acceptance tests. Do not promote until ordinary CI and explicit real-runtime checks pass.

## Managed catalog and load-time verification

`dsh nvidia catalog-sync` retrieves only public upstream tree metadata and persists a complete snapshot. Signature presence is explicitly not verification. This command is on demand; a periodic scheduler is still pending. The managed directory is `$DSH_HOME/nvidia/skills` and is visible only when the operator configures PHOENIX_NVIDIA_CERTIFICATE and PHOENIX_NVIDIA_CERT_SHA256 with independently approved values. The filesystem provider rechecks strict OMS signatures both at discovery and load, refusing missing, modified or unsigned bundles. This does not constitute a security sandbox for later script execution or revoke already injected instructions. Ordinary skill roots remain untouched. `dsh nvidia resource-advice MIB` reports free RAM/VRAM and conservative CPU/defer advice; GPU admission is disabled until a verified backend receipt is wired into existing ORION resource leases. The policy function has tested GPU/CPU/defer branches.

## Local service usage

For an operator-approved, already deployed loopback runtime, `dsh nvidia service-probe KIND ORIGIN` checks retriever/dynamo/tensorrt/cuopt endpoints. A successful health check is not an inference/optimization proof. NeMo Retriever supports actual reranking with `dsh nvidia rerank ORIGIN JSON_FILE`. Input is a workspace JSON file with model, query and passages; output is ordered indexes and logits, not rewritten documents. Keep private content local, use authorized shell and workspace only, and fall back to current retrieval if service fails. No cloud retry. Service and GPU probes and reranking record sanitized latest execution metadata under `$DSH_HOME/nvidia/last-receipt.json`; no queries, documents or tokens are persisted there. The settings panel does not yet consume it.

## Runtime integration increment

Set PHOENIX_NVIDIA_CATALOG_SYNC=1 explicitly for immediate and six-hour catalog metadata refresh during the web host lifetime. This is network metadata only, not unattended installation of remote instructions. Existing cache survives refresh failures. The Settings telemetry snapshot now reads bounded, sanitized catalog/receipt observations and hides them when telemetry is disabled. The CLI receipt remains a local operational record independent of token telemetry preference; clearing token counters does not remove it.

For configured loopback Dynamo or TensorRT-LLM OpenAI-compatible inference, use dsh nvidia chat ORIGIN JSON_FILE with model, prompt and optional maxTokens. cuOpt uses dsh nvidia cuopt-submit ORIGIN JSON_FILE then dsh nvidia cuopt-solution ORIGIN ID. Only a solver status of zero is labeled solved. Service installation, model provisioning and general streaming provider registration are separate work. These commands are not a substitute for normal permission checks or resource leases.

OpenShell remains a different-world runtime; never register it under the same-world sandbox contract without workspace mapping and policy acceptance. Real service and hardware acceptance, native tool dispatch, GPU admission leases, and CI are required before claiming completion.

## Native model-facing discovery and dispatch

When available use `nvidia_discover` first; it reports configured/reachable services with task hints. For relevant research and memory use `nvidia_rerank` on existing candidate passages; for an independently justified local specialist inference use `nvidia_specialist_inference`; for an explicitly authorized constrained solver request use `nvidia_optimize_submit` and `nvidia_optimize_result`. These tools are registered through the existing scoped PHOENIX registry, not a new orchestrator. Do not demand the user name NVIDIA when its tool fits the task. Prefer the existing equivalent tool if the NVIDIA service is disabled, busy, unavailable or offers no expected benefit. Never silently switch the main model. Validate rankings and solver constraints, never interpret a probe or request ID as proof of a completed operation. No external service installation or private data transfer by implication.

Owner configuration: PHOENIX_NVIDIA_NATIVE_TOOLS=1 plus independently provisioned PHOENIX_NVIDIA_RETRIEVER_ORIGIN, PHOENIX_NVIDIA_DYNAMO_ORIGIN, PHOENIX_NVIDIA_TENSORRT_ORIGIN or PHOENIX_NVIDIA_CUOPT_ORIGIN (explicit loopback only). cuOpt submission additionally requires PHOENIX_NVIDIA_CUOPT_SUBMIT=1. Recheck owner enablement at dispatch. One native operation at a time; this is not a RAM/VRAM lease or a sandbox. The CLI and native tools now share service clients. Actual service/hardware acceptance and normal CI remain required.
