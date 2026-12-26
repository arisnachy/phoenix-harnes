# Local Cinema perception: optional CPU visible-cut evidence

Uses only a configured local Python with PyAV/NumPy already present, and Node built-ins. No new installation, remote services, GPU, render, media mutation, or licensing change. No media files, manifests or machine-dependent paths are bundled. Does not issue approval.

## Host contract for reviewNgVisualEvidence

`reviewNgVisualMaster` already binds exact artifact SHA, prepares the local visual verifier and passes a `ReviewDeps` object to `reviewNgVisualEvidence`. Resolve this packaged script from a trusted installed application-relative path, not a model-provided string. Ensure packaging includes this folder alongside the existing runtime scripts. The `collectVisibleCuts` wrapper is callable in Node, taking trusted absolute `python` (existing media runtime), `allowedRoot` (actual authorized directory), `candidatePath`, `manifest` and caller abort signal. Do not broaden file-system policy to invoke the wrapper. Invoke after the candidate and its exact frame count are approved as a **media artifact**, not as semantically perfect. It rejects noncanonical/out-of-root artifacts, mismatched SHA, non-constant-rate presentation timestamps, or excessive size/frame count.

Prepare `manifest` with `candidateSha=input.candidateSha`, `totalFrames=input.frames`, verified FPS (24 for the currently fixed-rate NG route), `shots` containing contiguous `{ordinal,startFrame,endFrame,dialogue}` from the actual host-verified editorial timeline, existing QA statuses, and `expectedBoundaries` as sorted unique physical chunk boundaries plus editorial cuts. Frame indexing is zero-based and endFrame exclusive. A boundary is the first frame after a cut. Never infer a 96-frame shot for variable-duration plans; use the validated editorial data. If exact ranges or FPS are unavailable, leave this optional evidence unavailable rather than guessing. `providers` can be `{}`; to use the capability planner mark providers verified only after runtime, licensing and tests.

Add an optional `visibleCutEvidence` dependency/result to `reviewNgVisualEvidence`, acquired once in `reviewNgVisualMaster`. On measured results, compare **each actual visible cut location** that does not exactly match an already-reviewed boundary (including cuts just 1–3 frames off nominal seams). `windows` contains:

- `frame`: first frame after measured visual change, `first/last` inclusive ±2 frames clamped to artifact
- `samples`: the exact source frame ordinals, so both sides are examined
- `observedShotOrdinal` plus `plannedNextContextOrdinals` for semantic scene/action context (planned timelines can differ from visible edits)
- measurement scores and distance to nearest expected boundary, never semantic mismatch verdict

Use the existing `check` route for one new `kind:'visible-cut-candidate'` record per measured window. Build the storyboard from the adjacent planned shot(s) including anchor, cast, object positions and intended action/continuity; instruct verifier that a visible cut is **not itself a defect**. Ask whether the action, identity, wardrobe, props, style, scene/camera geometry and narrative are consistent across the actual transition. Keep existing per-shot, physical-seam, editorial-seam, whole-assembly, speech timing, dialogue and mouth checks. The comparison must sample the actual frame list, e.g. `check('visible-cut-candidate', ordinal, board, window.first, window.last, timeline, refs, speechExpected, window.samples)`, with `ordinal` unique per result and `timeline.ordinal` derived from appropriate planned context. Do not invent speech bounds for the seam; stills cannot certify audiovisual lag. The reviewer, never the CPU detector, records semantic findings. Extend receipt record type and UI if displaying extra review progress. Preserve full SHA binding before and after the existing reviewer, and use the same exact artifact when extracting samples.

The bounded default is 24 extra candidate windows. Unreviewed candidate frames are explicitly returned if this budget is exceeded; mark this supplementary evidence partial (not verified) and review them in later bounded passes or keep unknown. `unavailable` if probe cannot run is not a video defect or an approval; preserve existing review and record the missing independent evidence. Existing visual and audio approvals and repair rules remain authoritative. No automatic edit or rerender on a heuristic score alone; abrupt motion and intentional camera cuts may be legitimate. Gradual, same-color and subtle transitions may escape detection. Mask/pose/depth/audio specialist capabilities remain separately gated; this adapter only provides candidate edit evidence.

## Test commands (run in this directory)

- `node --test perception-planner.test.mjs host-adapter.test.mjs` (the synthetic subprocess test is skipped unless `PHOENIX_CINEMA_TEST_PYTHON` points to the pre-provisioned local media Python).
- Set `PHOENIX_CINEMA_TEST_PYTHON` to existing interpreter, then repeat Node tests for actual subprocess fixture (CPU only).
- `python -B -m unittest test_scene_probe` with existing PyAV/NumPy runtime, not a new dependency installation. Embedded Python may need the package directory added to sys.path explicitly.

Test videos are generated in ephemeral temporary folders; nothing real or personal is shipped.
