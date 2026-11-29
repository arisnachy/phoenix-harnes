# Adaptive local acceleration — Windows x64

Managed GGUF now attempts pinned CUDA 12.4 when NVIDIA telemetry is available, then Vulkan on device-probe failure. An unhealthy launched accelerator falls back to the existing CPU build. OpenVINO is an explicit experimental candidate (PHOENIX_LOCAL_ACCELERATION=openvino); a real device probe is required. To disable GPU probing set PHOENIX_LOCAL_ACCELERATION=cpu. To prefer Vulkan set it to vulkan. GPU libraries are installed in separate directories from the CPU runtime, with official archive digests, staging extraction and atomic activation. CUDA may download approximately 645 MB. No model weights are replaced.

A NVIDIA temperature reading of at least 85 C for all reported GPUs prevents a new GPU launch. This is only an admission guard, not a continuous thermal or power governor. The existing host RAM admission check remains conservative. A RAM-based GGUF context estimate is pinned before model fitting and reused at launch; it is not a measured VRAM or KV allocation. The configured native maximum is never exceeded. Restart or switch models to recalibrate. No temperature is fabricated when unsupported. Actual GPU offload, NPU use and speed require target-machine testing.

## Strata and LocalAI (operator-managed)

Both expose an OpenAI-compatible interface. PHOENIX's existing llm-pi-ai provider profiles accept custom api, baseURL, exact models, contextWindow and maxTokens. Use separate provider IDs (e.g. strata-local and localai-local) and exact installed model IDs; the endpoints must be loopback and must be running before use. Choose distinct ports if both engines are installed. Do not copy a consumer credential or send private records to a remote endpoint. Configure actual effective context, not the model's theoretical maximum.

Example provider profile fragment (replace the model ID and numbers with verified values):

    providers:
      strata-local:
        displayName: Strata Local
        api: openai-completions
        baseURL: http://127.0.0.1:8080/v1
        apiKeyEnv: STRATA_LOCAL_API_KEY
        models:
          - id: EXACT_INSTALLED_MODEL_ID
            contextWindow: 8192
            maxTokens: 1024

Use a separate LocalAI profile with its own loopback endpoint and credential reference. This is existing custom-provider support, not a new installer or automatic provider discovery. LocalAI's image/audio services are not wired into this change.

## Repeatable synthetic benchmark

    node scripts/phoenix-local-benchmark.mjs http://127.0.0.1:8080/v1 EXACT_INSTALLED_MODEL_ID
    node --test scripts/phoenix-local-benchmark.test.mjs

Set PHOENIX_LOCAL_BENCHMARK_KEY if the local engine requires authentication. The script runs two identical synthetic requests and a fake tool round trip, reports observed wall-clock latency and end-to-end token throughput when the server reports usage, and never executes a real tool. Run manually on an idle machine; no background benchmarking or automatic routing decision. No redirects or non-loopback targets are accepted.

## Deferred acceptance

No native Strata/LocalAI installer, automatic compatible DFlash draft discovery, persistent KV snapshots, LLMLingua model, RTK binary wrapper, VRAM-aware exact GGUF memory planner or tool-side-effect recovery has been implemented by this change. Those require separate contracts and tests. Do not mark the full program complete based on device discovery or transport alone.

Sources: https://github.com/ggml-org/llama.cpp/releases/tag/b10964 ; https://github.com/mehbul/strata ; https://localai.io/docs/api/openai-functions/

## Context and speculative decoding

Prompt caching is explicitly enabled for managed GGUF. Optional PHOENIX_LOCAL_SPECULATION=ngram enables llama.cpp's ngram-simple speculative mode without a draft model. If server startup fails, ordinary inference is attempted. It is off by default until a device benchmark demonstrates benefit. DFlash is opt-in and needs an exact target ID, a separately installed draft and SHA-256. It is not enabled by default. Persistent KV snapshots remain disabled because they may contain private conversation state.

The tool-result pruner retains bounded, exact error lines from the removed middle of recognized terminal logs, without altering the original append-only event. This is an RTK-inspired native improvement, not an RTK installation. The proxy waits for downstream backpressure and stops forwarding after the client disconnects; it does not automatically rerun external tools.

### External engine profile helper

    node scripts/phoenix-local-profile.mjs strata http://127.0.0.1:8080/v1
    node scripts/phoenix-local-profile.mjs localai http://127.0.0.1:8081/v1 EXACT_MODEL_ID 16384 2048

The first form discovers local model IDs; the second generates an existing pi-ai provider profile only if text and synthetic tool exchange pass. The given context/output limits are operator-supplied, not inferred from a model ID. The profile is printed, never applied to user configuration automatically. Set STRATA_LOCAL_API_KEY or LOCALAI_LOCAL_API_KEY in the Host environment as required (a local placeholder for unauthenticated loopback). No secret values appear in the generated profile.

### DFlash opt-in

Use PHOENIX_LOCAL_SPECULATION=dflash, PHOENIX_LOCAL_DFLASH_TARGET (exact managed target ID), PHOENIX_LOCAL_DFLASH_DRAFT (filename in managed models directory), and PHOENIX_LOCAL_DFLASH_SHA256. The candidate is checked for digest and conservative RAM headroom. This does not prove architecture/vocabulary compatibility or speed. A failed startup retries ordinary inference. Do not set this unless the target/draft pair is independently confirmed and benchmarked.
