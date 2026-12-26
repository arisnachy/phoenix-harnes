# Selective native final-part repair (qualification only)

This directory contains **PHOENIX-owned** source for a host-managed, opt-in local repair of the fourth native part of an already conserved four-part, 16-second NG project. It contains no user prompt, project, media, checkpoint, model path, cache witness, marker, or external upstream implementation.

The owning host prepares and validates the private request and exact saved request identity before acquiring its existing GPU lease. This worker is copied to a separately qualified local runtime, with the extension installed in the explicitly whitelisted Comfy custom-node directory, and invoked only by that owning host. It is not a standalone user-facing command, cannot acquire a GPU lease itself, and must never be started merely by setting an environment variable.

The private request binds immutable original graph and receipt SHA-256, original raw and editorial master hashes, exact reference input hashes, original model manifest and search configuration hashes, canonical physical checkpoint paths and checkpoint hashes, four native latent witnesses, and the new full structured shot document with a single own-part override for native index 3. The existing upstream per-part prompt key must match. The original editorial shot document is otherwise identical. Physical checkpoint hashes are streamed and verified before launching ComfyUI. File paths in the request are host-owned; model output or external instructions must not supply them.

The independent lazy guard refuses to request the sampler for native parts 1–3 and returns only their exact verified AV latent caches. It permits sampling the final native part only when its corrected exact key differs from the old key and no corrected candidate already exists. It refuses changed prefix keys, invalid bytes, mismatching shape, altered reference input, and missing caches rather than rendering from scratch. The original four latent files and both original master files remain preserved. The existing upstream streaming collector jointly decodes the revised sequence; it does not concatenate independent MP4 files.

The final worker receipt requires actual monitored evidence of exactly one eight-step sampler cycle, explicit three-prefix cache reuse and the new fourth-part output. The new master is a **candidate**, not an approved delivery. Joint decoding may alter lookahead picture/audio around the native boundary even when earlier latent bytes are unchanged; compare the earlier picture/audio, independently verify exact dialogue and mouth motion, and inspect both native and editorial seams before accepting. No whole-project visual approval is inferred from cache reuse. No longer-duration production is enabled by any candidate receipt.

Installation of the independent streaming extension and its pinned upstream dependencies is a separate qualification operation. This source does not install dependencies, edit runtime markers, publish files, load a GPU model, or launch a render.

Run syntax checks from the repository root:

    node --check scripts/phoenix-cinema/scale/retake4/ng-retake4-worker.mjs
    python -c "import ast,pathlib; ast.parse(pathlib.Path('scripts/phoenix-cinema/scale/retake4/comfy_extension/__init__.py').read_text(encoding='utf-8'))"

Functional runtime qualification additionally requires the actual pinned NG expansion, exact original AV latent witness proof, a real owning-host GPU lease, and independent final audiovisual QA. No synthetic model output is provided as evidence of rendering.
