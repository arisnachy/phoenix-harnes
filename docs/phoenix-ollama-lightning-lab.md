# PHOENIX Lightning — Ollama validation on the target machine

This is an explicit local experiment, not a production setting migration. Close or pause all other inference clients before running it. The lab cannot lock external Ollama clients. No cloud calls, external tool execution, model download, or configuration write is performed.

## Cognitive prefix

Use a session JSONL whose latest full request/header belongs to Phoenix Local, or a user-supplied native Ollama wire JSON. The session header is pre-adapter-fitting, not proof of an identical native prompt. The wire option preserves leading messages and tool declarations, but not subsequent conversation history. Both use a synthetic user suffix; actual cache reuse depends on the model template and runner. Never share the source JSONL or wire payload.

```powershell
node scripts/phoenix-ollama-lightning-lab.mjs --model bonsai-2:4b --exclusive --session "C:\path\session.jsonl" --prewarm-only --report prewarm.json
```

This uses the currently resident verified window unless explicitly supplied, makes one native request, and discards the generated token and all proposed tool calls. It does not mark the cognitive prefix ready until the request completes. Inspect the report, then submit an actual greeting in PHOENIX and inspect lastNativeRequest and lastNativePass in loopback metadata. The next actual prompt may differ; only measured native cache reads prove reuse.

## Controlled batch comparison

```powershell
node scripts/phoenix-ollama-lightning-lab.mjs --model bonsai-2:4b --exclusive --session "C:\path\session.jsonl" --batches default,64,128,256 --reset --report lightning-batch.json
```

The explicit reset unloads only the selected model before each candidate; it must not be used during a live turn. Each candidate uses the same selected context and synthetic questions; the lab monitors the host RAM reserve, checks residency, records visible TTFT, prefill, cache counters when present, and verifies exact arithmetic and a native tool round trip followed by normal chat. The tool response is a synthetic receipt, not a real external action. Non-native tool models need a separate Phoenix fallback-path quality test. No candidate is promoted automatically. Repeat the experiment on the target hardware before adopting a provisional recommendation. A reset confirms an unloaded model, not necessarily an empty persistent cache.

Use no session or wire option for an initial synthetic smoke run. A real 36k-token uncached prefix on a CPU may take many minutes; the lab timeout is independent of production timeouts.

## Persistence and microbatch

Standard Ollama exposes num_batch as a runner load option. Changing it can replace a resident runner, so do not tune on interactive turns. Independent num_ubatch is not exposed in the standard Runner API checked for this work. Ollama's documented OLLAMA_KV_CACHE_DIR and OLLAMA_KV_CACHE_SIZE are for MLX. No supported restart-persistent llama.cpp KV API was established for the target Windows build. The lab does not pretend the numeric report or session log is a KV checkpoint. Do not reach into a private runner port or enable an unverified global option.

References:
- https://github.com/ollama/ollama/blob/main/api/types.go
- https://github.com/ollama/ollama/blob/main/docs/faq.mdx

Remaining production work: automatic prefill at a verified session boundary, actual native request cache receipts, fingerprint-bound tuning profile admission, and target-machine cold/warm/tool/timeout and quality measurements. Keep the prior production default until those gates pass.
