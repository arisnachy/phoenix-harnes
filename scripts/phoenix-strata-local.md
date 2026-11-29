# PHOENIX · optional local Strata engine
This is an explicit, reversible Windows x64 helper, not a change to the default cloud or GGUF route. Upstream Strata v0.2.23 is pinned; its installer SHA-256 comes from the GitHub release asset digest. The installer verifies its archive and signed feed. No model is downloaded during Status, Install or Plan; Launch may download large weights and engine components.
 
```powershell
powershell -NoProfile -File scripts/phoenix-strata-local.ps1 -Action Status
powershell -NoProfile -File scripts/phoenix-strata-local.ps1 -Action Install
powershell -NoProfile -File scripts/phoenix-strata-local.ps1 -Action Plan
powershell -NoProfile -File scripts/phoenix-strata-local.ps1 -Action Launch
```
 
The helper suggests a conservative Inkling 2 Mini variant from measured NVIDIA free/total VRAM and host available RAM. AMD/Intel, hybrid memory and unreported VRAM require an explicit candidate, e.g. `-Model SQ-10 -Action Plan`. The upstream plan owns actual fit; the recommendation is not a guarantee. The model's allocated context can be explicitly changed with `-Context`. The default 8192 is a starting point, not the model's hard maximum. Do not force DFlash 2: `--drafting auto` delegates the decision to Strata's benchmark, which keeps drafting only when beneficial. One slot preserves context; no forced restarts, LAN exposure or silent replacement of an existing user installation.
 
In Settings > Models > Add custom provider, use provider ID `strata`, OpenAI completions, the loopback URL printed by the helper, and discover the exact installed model. Use the credential if required by Strata. Enter the actual operational context and output cap; do not assume advertised native capacity. The PHOENIX local prefill policy is applied only to explicitly configured loopback Strata routes.
 
Benchmark with synthetic data only: set STRATA_MODEL, STRATA_CONTEXT_WINDOW and PHOENIX_LOCAL_BENCH_PORT, optionally STRATA_API_KEY, then run `node scripts/phoenix-local-cache-benchmark.mjs --strata`. Compare auto drafting and drafting off using the same model, actual context and GPU placement. This is a latency/isolation probe, not a comprehensive safety or quality certification. The runtime has not been validated on the user's GPU. For real deployments validate tool-call round trips and reasoning controls before use. Do not use shared/persistent prompt cache for protected records until isolated and independently validated.
 
Upstream: https://github.com/Niko1221/Strata/releases/tag/v0.2.23 ; https://github.com/Niko1221/Strata/blob/v0.2.23/docs/TERMINAL_LAUNCH.md ; https://github.com/Niko1221/Strata/blob/v0.2.23/docs/MODELS.md .

## Native hybrid placement

After Install, Status reads Strata's native inkling_fit planner with isolated bundled Python. Estimates cover expert VRAM/RAM/SSD, host KV and context fit. The selected NVIDIA card is passed to launch. Quality is default; -Preference speed favors full VRAM. An explicitly selected model/context is not silently reduced. -AllowDiskTier opts in to estimated expert spill with disk headroom guard. -Tune quick uses the native tuner and saved results; -Tune skip avoids calibration. No tune-allow-small. AMD/Intel/UMA still require upstream configuration. The upstream plan and actual startup remain authoritative. Run python scripts/phoenix-strata-placement.py --self-test for wrapper tests using a fake planner.
