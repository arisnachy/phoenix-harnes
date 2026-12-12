# PHOENIX Hearth live mode (explicit experimental activation)

The actual desktop local provider can route its complete text chat and tool schemas to a native llama-server backed by the existing persistent cognitive AOT snapshot. No automatic cloud/Ollama fallback, no shortened persona, no tool execution in the bridge. Existing Ollama mode is unchanged unless the user explicitly opts in.

This is not an assertion of identical Ollama template semantics or 1–5 second response time. The exact artifact is pinned for the bridge lifetime. Native model/template support and cache reuse must qualify. Changed prefixes select the longest measured token overlap and use native rollback or a clean slot. A cache miss is not a permanent rejection; native integrity, context admission and authorization remain enforced. Multimodal requests and unrelated auxiliary prompts are not supported by this experimental path.

## Windows procedure

Use an up-to-date, verified llama-server build with recurrent checkpoint save/restore support (upstream ggml-org/llama.cpp #26004) and support for your exact GGUF quantization. Do not use an older pinned binary just because it is installed. The original Ollama model remains installed. Use a private directory on encrypted storage with owner-only permissions: captures and snapshots may contain private conversation and system context. Do not commit or upload them.

1. Close the existing desktop Host. In the shell that launches PHOENIX, set PHOENIX_LOCAL_CAPTURE_DIR to an existing empty private absolute directory. Leave PHOENIX_LOCAL_HEARTH_CONFIG unset. Disable PHOENIX_LOCAL_COGNITIVE_PREWARM for this capture. Launch PHOENIX from that shell so the Host inherits these settings.
2. Select the exact installed Ollama model. Send two different normal text questions from the same authorized scope; cancel the long responses after the corresponding request-a.json and request-b.json appear. The Host writes at most two authenticated requests, before queue admission. If an auxiliary request was captured or the shared native prefix is too short, recapture in a new empty directory; do not edit the captured instructions.
3. Close PHOENIX and release the selected Ollama runner (ollama stop EXACT_TAG). Keep the Ollama service available for metadata. Do not run two heavy model processes on insufficient RAM.
4. From the updated runtime checkout, run the existing snapshot script with two captures and explicit live mode. Use a verified private state directory. Example configuration only for the currently observed Bonsai CPU allocation; select actual compatible values for other hardware/models:

~~~powershell
$env:PHOENIX_COGNITIVE_AOT = "1"
$env:PHOENIX_COGNITIVE_LIVE = "1"
Remove-Item Env:PHOENIX_COGNITIVE_COMPILE -ErrorAction SilentlyContinue
node scripts/phoenix-cognitive-snapshot.mjs $llamaServer "ollama:bonsai-2:4b" (Join-Path $captureDir "request-a.json") $stateDir 73728 f16 256 128 8 0 (Join-Path $captureDir "request-b.json")
~~~

The script must finish native prefill once (potentially many minutes on CPU), save, restart, restore, and demonstrate real cache reuse before exposing an authenticated loopback bridge. It then prints hearth-live-ready and writes hearth-live.json in the state directory. Keep the process open. On future runs with the same qualified state the initial prefill can be skipped. A failure to qualify is a blocker, not a successful acceleration.

5. In the shell that launches the desktop set PHOENIX_LOCAL_HEARTH_CONFIG to the absolute path of hearth-live.json. Remove PHOENIX_LOCAL_CAPTURE_DIR and PHOENIX_LOCAL_COGNITIVE_PREWARM from that shell. Start PHOENIX from it. The actual local provider uses the bridge only for the exact matching selected Ollama tag, with native context admission and authenticated streaming. No implicit backend substitution. The experimental setting suppresses idle Ollama calibration to avoid competing for RAM.
6. Test greeting, follow-up, substantive Spanish question and authorized tool call. Inspect hearth-live-pass console evidence: inputTokens, cachedTokens, firstVisibleMs, restoreAndTemplateMs, prefillMs and reuseVerified. Native stream timing fields may be absent; absent evidence must not be treated as a cache hit. Verify behavior against the ordinary model before wider use. If a prompt changes before the qualified prefix, the bridge checks the exact native token IDs against the base and most recent continuation. Native rollback/re-evaluation is verified before saving a new continuation; if restoration or preparation fails, the bridge erases the idle native slot and retries preparation/inference on the same model before any assistant output or tool dispatch. A new cold prompt may still require substantial CPU work and is subject to the existing request deadline. Inspect recovery, matchingTokens, restoredTokens, initialCache, preparedTokens, cachedTokens and firstVisibleMs; matching tokens are not proof of native cache hits. Refresh the private capture/profile after material configuration changes to accelerate startup. Do not use old permissions or a stale context to force a cache hit.

Stop the bridge with Ctrl+C; it removes its own live config and stops its native runner. Close PHOENIX, remove PHOENIX_LOCAL_HEARTH_CONFIG from the launch shell and restart to return to ordinary Ollama. Retained private snapshots can be deleted by their owner when no longer needed.

No automatic model migration, context truncation or publication of user data is performed.
