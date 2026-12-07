# Adaptive local inference

English | [中文](phoenix-local-adaptive-acceleration.zh.md)

## Managed engines

On Windows x64, PHOENIX can prepare pinned CUDA 12.4 or Vulkan builds and probe actual devices. OpenVINO is experimental and opt-in via `PHOENIX_LOCAL_ACCELERATION=openvino`. Set the variable to `cpu` to disable acceleration. CUDA libraries are separately verified and installed. Failed startup falls back to CPU without replacing model weights. The RAM-based context estimate is pinned for the selected model; it is not a measurement of VRAM or exact KV usage. The NVIDIA startup temperature gate is not a continuous thermal controller.

## External engines

Use a running loopback endpoint and the exact installed model ID. The following commands discover models or produce a tool-tested provider profile; they do not apply configuration automatically.

    node scripts/phoenix-local-profile.mjs strata http://127.0.0.1:8080/v1
    node scripts/phoenix-local-profile.mjs localai http://127.0.0.1:8081/v1 EXACT_MODEL_ID 16384 2048

Set STRATA_LOCAL_API_KEY or LOCALAI_LOCAL_API_KEY when needed. Supply the effective context and output limits, not theoretical capacities.

On Windows, install the pinned LocalAI executable explicitly:

    powershell -File scripts/phoenix-localai-install.ps1

The installer checks the official SHA-256 and size and does not launch a service, install model weights, or replace existing versions. The Strata library in Local Studio offers the managed Strata installation path.

## Measurement and cache

    node scripts/phoenix-local-benchmark.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node scripts/phoenix-local-calibrate.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node --test scripts/phoenix-local-benchmark.test.mjs scripts/phoenix-local-profile.test.mjs scripts/phoenix-local-calibrate.test.mjs

The calibration command persists only synthetic benchmark metrics in a private local directory. It never submits real user content or executes a real tool. It does not automatically select a backend. Prompt caching is enabled in memory. Persistent conversation KV snapshots remain disabled until session isolation and deletion can be verified.

## Speculation and recovery

DFlash defaults to automatic selection for exact supported managed targets. The initial pair is Qwen3.5-4B Q4_K_M with a pinned Q4_0 draft (368 MB). The draft is verified by SHA-256, and may download on local startup only when estimated RAM and disk headroom permit, with a 30-second network deadline. Failed provisioning or startup falls back to ordinary inference. Unknown targets and external engines are not guessed from model names. Set PHOENIX_LOCAL_SPECULATION=off to disable or =ngram for no-draft speculation. Explicit manual DFlash remains available with =dflash and PHOENIX_LOCAL_DFLASH_TARGET, PHOENIX_LOCAL_DFLASH_DRAFT and PHOENIX_LOCAL_DFLASH_SHA256. No speed is guaranteed.

Terminal compaction keeps bounded exact diagnostic lines and preserves the original event. Streaming backpressure is bounded; external tool actions are never automatically replayed. Full tool-side-effect reconciliation, LLMLingua-2, RTK binary integration, LocalAI multimodal wiring, VRAM-aware context tuning and continuous thermal control remain unverified or unimplemented. Actual Windows hardware and quality benchmarks remain release gates.

## Measuring local inference

The benchmark keeps the synthetic tool round-trip and adds repeated short and long streaming chat samples, including visible time to first token. Report engine decode throughput only when the endpoint supplies backend timing data. Use identical prompts, model weights, context, output budgets, temperature, hardware and engine versions when comparing direct Strata with the Phoenix proxy. Record cold startup separately from repeated requests. A benchmark against one model or backend does not establish performance on other configurations.

For an already active managed Strata model, the Phoenix Local proxy accepts GET at `/v1/phoenix-local/strata/status` and an explicit POST at `/v1/phoenix-local/strata/benchmark`. Both require the built-in loopback provider authorization. These routes do not select, install or start a model. The benchmark performs inference and competes for the same admission as chat. The official Strata engine controls how weights and KV cache are placed across its supported devices. Phoenix does not change those settings during a turn.

The shared local inference queue bounds concurrent work and waiting time. Model startup retains the backend's existing fit checks and RAM safeguards. This queue covers the Phoenix Local proxy. External clients of the same engine and separate media workers retain their own resource lifecycle.

## Local capability profiling

    node scripts/phoenix-local-benchmark.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID --capabilities

This explicit, sequential synthetic smoke probe checks arithmetic, strict structured output, updated-context retrieval, code tracing and uncertainty. It reports pass, fail and unavailable separately, with advisory deterministic assistance suggestions. It neither executes generated code nor modifies routing or model settings. It sends no workspace or user content, retains no raw answers, and rejects non-loopback endpoints and redirects. Five fixtures do not establish general model intelligence.

## Document context benchmark

With an installed Ollama model selected in Phoenix Local, run the benchmark from the checkout root. Use the selected Phoenix Local model ID from its loopback metadata, such as `qwen3.5-2b-ollama-q4-k-m`.

    node scripts/phoenix-local-context-benchmark.mjs http://127.0.0.1:17842/v1 qwen3.5-2b-ollama-q4-k-m

The JSON report includes the physical window, the logical target, source coverage, exact recovery of three synthetic codes, elapsed time, and aggregate inference usage. The command exits with status 1 when coverage or recall fails. A passing run measures this fixture at the observed configuration. Physical certification requires a separate workload sized to each candidate window.

The local document route accepts `x-phoenix-local-checkpoint` with a client-generated 32-byte random key encoded as lowercase hexadecimal. On restart, send `sourceSha256` (the SHA-256 of the original UTF-8 text) and the same `question` and key. PHOENIX authenticates the journal and resumes at the first uncommitted range for the same Ollama artifact, runtime version, and physical window. Keep the key private. The local application-data directory holds encrypted source chunks, page evidence and the checkpoint.

On Windows, run the read-only observer during an experiment to record physical RAM, commit, pagefile usage, SSD inventory, disk activity, and runner and Node working sets and private bytes. When `nvidia-smi` is available, the report includes live NVIDIA VRAM. Use measurement timestamps when comparing pressure with a workload.

    powershell -NoProfile -File scripts/phoenix-local-memory-observe.ps1 -Samples 30 -IntervalSeconds 5
