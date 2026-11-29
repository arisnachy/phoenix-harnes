# Adaptive local inference

English | [中文](phoenix-local-adaptive-acceleration.zh.md)

## Managed engines

On Windows x64, PHOENIX can prepare pinned CUDA 12.4 or Vulkan builds and
probe actual devices. OpenVINO is experimental and opt-in via
`PHOENIX_LOCAL_ACCELERATION=openvino`. Set the variable to `cpu` to
disable acceleration. CUDA libraries are separately verified and installed.
Failed startup falls back to CPU without replacing model weights. The RAM-based
context estimate is pinned for the selected model; it is not a measurement
of VRAM or exact KV usage. The NVIDIA startup temperature gate is not a
continuous thermal controller.

## External engines

Use a running loopback endpoint and the exact installed model ID.
The following commands discover models or produce a tool-tested provider
profile; they do not apply configuration automatically.

    node scripts/phoenix-local-profile.mjs strata http://127.0.0.1:8080/v1
    node scripts/phoenix-local-profile.mjs localai http://127.0.0.1:8081/v1 EXACT_MODEL_ID 16384 2048

    node scripts/phoenix-local-profile.mjs argodrive http://127.0.0.1:8082/v1 EXACT_MODEL_ID 2048 256

Set STRATA_LOCAL_API_KEY, LOCALAI_LOCAL_API_KEY or ARGODRIVE_LOCAL_API_KEY when needed.
Argodrive is an optional externally managed OpenAI-compatible server, not an automatic installer.
See [Argodrive DS4 upstream](https://github.com/argonautlabsai/argodrive-ds4-kimi-k3.1).
Windows/WSL2 networking, GPU capability, expert storage, context and model quality must be verified before enabling a profile. Kimi K3.1 Pro is not validated on a 12 GB GPU or a 1 TB SSD.
Supply the effective context and output limits, not theoretical capacities.

On Windows, install the pinned LocalAI executable explicitly:

    powershell -File scripts/phoenix-localai-install.ps1

The installer checks the official SHA-256 and size and does not launch a
service, install model weights, or replace existing versions. Strata has
no verified Windows binary in its inspected tagged release; install it
using its upstream instructions.

## Measurement and cache

    node scripts/phoenix-local-benchmark.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node scripts/phoenix-local-calibrate.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node --test scripts/phoenix-local-benchmark.test.mjs scripts/phoenix-local-profile.test.mjs scripts/phoenix-local-calibrate.test.mjs

The calibration command persists only synthetic benchmark metrics in a
private local directory. It never submits real user content or executes
a real tool. It does not automatically select a backend. Prompt caching
is enabled in memory. Persistent conversation KV snapshots remain disabled
until session isolation and deletion can be verified.

## Speculation and recovery

DFlash defaults to automatic selection for exact supported managed targets.
The initial pair is Qwen3.5-4B Q4_K_M with a pinned Q4_0 draft (368 MB).
The draft is verified by SHA-256, and may download on local startup only
when estimated RAM and disk headroom permit, with a 30-second network
deadline. Failed provisioning or startup falls back to ordinary inference.
Unknown targets and external engines are not guessed from model names.
Set PHOENIX_LOCAL_SPECULATION=off to disable or =ngram for no-draft
speculation. Explicit manual DFlash remains available with =dflash and
PHOENIX_LOCAL_DFLASH_TARGET, PHOENIX_LOCAL_DFLASH_DRAFT and
PHOENIX_LOCAL_DFLASH_SHA256. No speed is guaranteed.

Terminal compaction keeps bounded exact diagnostic lines and preserves the
original event. Streaming backpressure is bounded; external tool actions
are never automatically replayed. Full tool-side-effect reconciliation,
LLMLingua-2, RTK binary integration, automatic Strata installation,
LocalAI multimodal wiring, VRAM-aware context tuning and continuous thermal
control remain unverified or unimplemented. Actual Windows hardware and
quality benchmarks remain release gates.
