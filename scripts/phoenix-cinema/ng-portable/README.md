# PHOENIX NG portable worker (owned code only)

This package contains only PHOENIX-owned adapters, CPU verification, preview playback and the worker. It deliberately omits external ComfyUI and the GPL-3.0 seesee75-commits/ComfyUI-MiniMaxH3-Director source and weights. Install dependencies independently in a private local runtime with applicable licenses/source obligations; do not copy GPL implementation into PHOENIX. External Director must be pristine checkout of commit 6664d75f459d06a9672ac8fbf28ffec59fbaf71a (v1.0.1). The package has no downloader and will never fetch models or use cloud APIs.

## Local configuration (never commit)
Provision separate canonical absolute paths:
- runtimeRoot: private installation parent
- comfyRoot: isolated ComfyUI 0.47.0 core
- depsRoot: isolated reviewed OpenCV dependency installation
- jobsRoot: separate owned job directory, not inside Comfy, upstream or models
- upstreamRoot: externally installed clean pinned NG repository
- modelsRoot: already installed four verified checkpoint/encoder/VAE files, model categories as specified by provisioning constants
- pythonRoot/pythonPath: independently isolated and verified portable Python. Adjacent ._pth may include only verified local Python/Comfy roots, never another installation. Installed Python includes torch, av, numpy, Pillow and reviewed Comfy dependencies.

Place external upstream as the exact custom node target ComfyUI-MiniMaxH3-Director in comfyRoot/custom_nodes. Copy the two owned preview-node files into PHOENIX-NG-Take-Preview in the same isolated custom_nodes folder; no other custom nodes permitted. Own preview code uses external API only. No activation in default production Comfy.

Create draft JSON with schemaVersion:1 and all path fields above. Run:
`node provision-contract.mjs --attest draft.json new-host-config.json`
This reads all existing model and runtime files (including Python environment and source code) and verifies exact known model SHA256/bytes, pinned clean upstream Git commit, owned preview hash equality, and stores deterministic runtime/own-code hashes. It may take time for large assets; no inference occurs. It returns the config SHA256. Host pins that exact config SHA independently, not from an untrusted user request. Never distribute generated config or personal paths.

`node provision-contract.mjs --verify new-host-config.json <config SHA256>`
Repeat verification on trusted host. Full verification is deliberately performed before every launch; no shortcut based on file timestamps. Host may optimize by designing a separately qualified immutable runtime attestation lifecycle, not silently weakening checks.

## Worker
Invoke from a trusted host with env PHOENIX_NG_HOST_CONFIG and PHOENIX_NG_HOST_CONFIG_SHA256. For --render host also acquires actual GPU lease and sets PHOENIX_NG_GPU_LEASE=held-by-phoenix; this env is a guard, not by itself proof of exclusive ownership. Child IPC abort/cancel or disconnect terminates worker's own process. CPU-only `node ng-worker-preview.mjs --dry-run <request.json>` validates the metadata plan; do not render before real qualification. Current accepted duration contract 8 or 12 seconds, 2 or 3 editorial 4-second shots. No long-runtime claim. All outputs under unique jobsRoot job directories. Worker owns unique localhost port, whitelist only verified external NG and own preview, offline. Raw sources remain intact. Native render chunks can differ from editorial cuts; final trimmed video needs host speech/visual/seam validation. Candidate preview is not final accepted clip.

## Qualification tests
`node portable-contract.test.mjs` verifies fail-closed configuration and lease behavior on CPU, no installed runtime needed. Positive qualification requires independently provisioned runtime, reviewed hashes, CPU metadata dry-run with real plan, then real controlled Desktop GPU test. Never reuse production custom node folder or an unverified dependency. Local receipts/model paths and config remain private; no user file or source repository automatically published.
