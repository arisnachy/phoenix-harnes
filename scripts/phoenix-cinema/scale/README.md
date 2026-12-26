# Native NG scale qualification (not enabled)

This is isolated PHOENIX-owned planning, timeline, media and Comfy graph contract code. It does not install an external package, change runtime markers, render video, use cloud services, or enable production beyond the currently qualified lengths. The CPU-plan fixture contains only a synthetic scene and a minimal projection of the real upstream planner response; it contains no model weights, cache tensors, user images, videos, private prompts or local machine paths.

## Short tests before one minute

For exact 24 fps editorial takes of four seconds, the native H3 sample grid is 17k + 5 frames with 22-frame retained heads. A native plan can snap down, losing editorial frames. Preserve the editorial shot ranges, explicitly plan the native frame ceiling, then inspect and trim the surplus only if two local speech traces independently prove no requested or unexpected speech is lost. The actual CPU planner yielded:

| Editorial | Native frames | Native parts | Planner warnings |
| --- | ---: | ---: | --- |
| 16 s | 396 | 4 | none |
| 20 s | 481 | 5 | late_change |
| 24 s | 583 | 6 | audio_dulling |
| 60 s | 1450 | 15 | audio_dulling |

The 16-second gate is explicit host opt-in and includes a conservative free system RAM floor and exclusive GPU lease. It is not a guarantee of peak RSS. Measure actual VRAM, system available/committed memory and render/QA times. The module never authorizes 20, 24 or 60 seconds. A sweep of native chunk targets and supported pin windows did not eliminate all warnings within the previously bounded sampled-frame budget. Do not hide these warnings, force a cut without a genuine reference, or treat a quiet scene as proof of continuity.

The optional PyAV module verifies exact picture/audio counts and writes a distinct candidate file. It refuses existing targets. Its synthetic tests exercise CPU-only media, not model generation. PyAV/numpy must already be available in the isolated local video runtime; this directory does not add dependencies.

## One-minute design (qualification only)

Maintain one immutable global project, with stable model/assets/settings identity, native chunk indexes/seeds and exact editorial ranges. Divide the 15 native parts into operational windows of 4, 4, 4 and 3, not four independent creative projects. The windows span native frames 0–413, 413–787, 787–1161 and 1161–1450. These are not the four-second editorial boundaries.

The optional Comfy extension is own code. It must be installed separately into an explicitly authorized, pinned local NG/Comfy runtime, with its files hashed and the existing upstream nodes and model artifacts independently verified. Do not copy upstream source into this repository. The extension calls the existing public graph and cache APIs: preserve global ChunkJob identities, save each exact native AV latent using the upstream cache, verify the predecessor key and SHA-256 with bounded weights-only CPU decoding, then supply the prior latent through StartLoop initial_iteration_value and NGChunkConditioning previous. It must never load arbitrary pickle objects or trust a path emitted by a model. The owner must bind output directory, cache scope, model digest, immutable project and assets, verified witness sequence and GPU lease. The opt-in PHOENIX_NG_WINDOW_ENABLE and PHOENIX_NG_WINDOW_OUTPUT environment fields are host controls, not model arguments.

After all window caches are checked, the original joint native project goes through the upstream streaming NGCollectVideo node, which preserves latent-space overlap/lookahead and bounded decoded frame working sets. Never concatenate independently decoded window MP4s and call that continuity. The extension graph is only a qualification candidate: actual multi-window sampler execution, Comfy output receipt handling, restart/reuse behavior, streaming decode, cancellation and peak GPU/RAM remain unverified. Native cache witnesses are not accepted visual takes. No 1-minute launch until those and the shorter-stage review gates pass.

## Review windows

The separate QA contract uses overlapping, exact-master extractions of at most 16 seconds, with 12-second core ranges and up to two seconds of context on either side. Preserve absolute timestamps from a shared full master SHA. Visual evidence must cover every editorial shot and both native and editorial seams. Speech evidence must come from two independent local traces with matching utterances and measured bounds; the reference contract currently compares literal text, so a host integration must preserve raw texts and use an independently verified pronunciation-agreement adapter before accepting dialectal variations. Extra speech and non-speech/ambient evidence must also be verified. All QA windows remain candidate evidence; final whole-master picture, sound, timing, audio drift, style, and continuity review are separately required.

## CPU tests

From repository root:

    node --test scripts/phoenix-cinema/scale/*.test.mjs
    python -B scripts/phoenix-cinema/scale/test_exact_media.py

For reviewer integration, the real pinned NG graph expansion must be exercised with the candidate extension in CPU mode before any GPU test. The test fixture here is synthetic and does not emulate Comfy execution.
