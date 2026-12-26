# Trusted host adapter contract: optional local soundtrack

Default is native H3 audio preserved. This optional worker runs only after approved native video and sound; it never becomes a mandatory dependency of native generation, repair, inspection or resumption. No external API or usage charges.

1. Director proposes a GLOBAL soundtrack timeline (music, ambience, effects, intentional silence), not per-shot independent music. A creative plan is not permission to download, execute, clone voice, or assert rights.
2. Host checks user intent and qualified assets. No request or no qualified assets: deliver unchanged native candidate under its own approval, report optional audio unavailable if applicable. Do not invent music.
3. Only a host-owned registered, qualified local generator adapter may create music. ACE-Step 1.5 is optional and not installed. Never download at render time, call a paid endpoint, or execute model-supplied shell/argv/paths/URLs. Fixed audited executable, exact version plus SHA256, weights/config/manifest SHA256 and verified rights; bounded structured stdin or fixed sanitized arguments, shell=false, closed environment, offline, cwd isolated per job, bounded timeout and cancellation.
4. GPU generation only obtains the established exclusive lease **after H3 and Qwen release it**; batch 1, bounded VRAM/time, automatic cleanup and lease release. No change to calibrated engine profiles. CPU mixer never needs GPU. If unavailable/failed, preserve the native original and report specific optional issue. Never silently switch provider.
5. Host stores only verified, job-owned assets in dedicated authorized root. Host independently verifies exact model and input permissions, provenance, source SHA, attribution, commercialUse, loop safety and voice/identity consent if relevant. LLM cannot self-attest; permissive source code does not clear checkpoint licenses. NC/research-only weights are inadmissible. Rights record retained with production manifest.
6. Run existing independent local ASR on exact approved assembled native SHA. Translate accepted line IDs, speaker labels and corroborated start/end/latestEnd to v1 speech evidence. Never invent timing or speaker identity; ASR corroborates words and timing, visual review determines speaker. Expected silence requires affirmative no-dialogue review. Rebuild evidence if any dependent shot/audio changes.
7. Invoke fixed Python worker with bounded timeout and explicit per-job relative paths; no pip install, no broad allowed-directory setting. Keep source unchanged and approved takes; candidate output location must not exist. For video mux, decoded video stream SHA must equal native. Validate receipt and source/output hashes before candidate exposure. If a guard fails, no promotion.
8. Re-review postmix dialogue, intelligibility, lips/voice ownership, music/ambience continuity, expected effects and playback independently. Technical metrics are diagnostic, not a creative verdict. Worker always returns approved=false. Only existing review/repair gates may approve; original remains available.

## Future ACE-Step local registration (contract, not an executable)

- adapterId: local-ace-step-1.5; capability local-music; no arbitrary voice cloning or external API.
- exact executablePath, executableSha256, version; exact checkpoint SHA and manifest, architecture and documented license evidence; no URLs fetched at runtime.
- job: requestHash, nativeSha256, asset role, seed, duration, original style intent, checkpoint/engine SHA, elapsed time, cancellation, exit receipt.
- scheduler: existing exclusive lease (after H3/Qwen release), batch 1, tested VRAM/time bounds and safe cleanup.
- asset receipt: assetId, relativePath, sha256, sampleRate, duration, source, attribution, license, commercialUse, loopSafe.
- qualification: actual local GPU peak/time, playable output, explicit commercial model/input rights, no network, bounded cancellation and cleanup; disabled until passed.

Official model card https://huggingface.co/ACE-Music/Ace-Step1.5 (MIT; exact edition and inputs still require review). Start qualification of 2B Turbo with optional CPU offload on 12 GB; not proven here. No model install performed.

## Release gate

CPU suite checks synthetic global mixing up to 180 seconds and an 8-second MP4 where every decoded video frame is unchanged. It does not prove actual recognition or artistic quality. Integrate optional adapter only after natural-language Desktop proof, then 60/120/180-second qualification. Do not publish merely because synthetic math passed.
