/** Native PHOENIX authoring material, not copied upstream instructions.
 * Source concepts: AlterLab FC Sound Design Planner (MIT), MRCalderon3D Everything
 * AI Filmmaking music-composition, music-direction and edit-planning (MIT), and
 * public API documentation linked inside. No engine or external skill is executed. */
export const h3AudiovisualSkills:Readonly<Record<string,string>>={
  'phoenix/skills/series-audiovisual-identity/SKILL.md':`---
name: series-audiovisual-identity
description: Build reusable series and season openings, endings, logos, episode titles, music, credits and trailers.
version: 1
---
# Identidad audiovisual de series y películas

## Inputs and authority
Use the approved series ID, season and current canon (never a new invented ID for an existing series), requested format, target audience, visual bible, cast versions at the intended chronology and existing approved audiovisual assets. If missing, plan an original package. No need to ask about arbitrary creative choices the user delegated. A project record is a proposal until the authorized host stores it and the asset passes review. The host's actual media schema, local-only permissions, approved rendering profile and cancellation rules prevail.

## Direction and deliverables
1. Establish a recognizable audiovisual thesis in a sentence: emotional promise, visual motif, musical motif, color, typography and camera grammar. Define what the audience should feel by the fifth second. Avoid using an existing anime's theme, logo, character or identifiable protected excerpt as a template for copying.
2. Search approved local project metadata before creating anything. Reuse an approved season opening and ending unchanged by byte/hash. A new episode changes its title card and credits only; a new season version is a proposed separate asset, never an overwrite or retroactive canon change.
3. Lock a music brief and create/select the original song or score first; obtain a verified local audio file, exact length, cue/beat map and lyrics or no-vocal designation. Do not invent an audio-generation capability or begin rendering the opening to a nonexistent soundtrack.
4. Write a timed storyboard based on musical phrase boundaries. Character reveals communicate personality through playable actions. Ensemble frames establish relationships; silhouettes and props can seed mysteries without spoiling future plot; hero images identify key cast. Use transitions motivated by sound, motion or meaning, not a random montage. Require references to known characters and locations with their actual chronology.
5. Example configurable 90-second opening: 0–10 world and motif; 10–25 cast reveals; 25–40 conflict and development; 40–65 musical peak with increasingly decisive imagery; 65–80 climactic visual motif/foreshadowing; 80–90 clean title reveal and musical cadence. A 30-second version uses fewer complete phrases, not speed-up of the 90-second one. Keep opening title as deterministic overlay separate from generated video.
6. Ending is a distinct emotional resolution: reprise one motif in a new tempo/instrumentation; give characters an ordinary, contemplative or revealing moment; preserve room for readable credit animation. A post-credit beat is new narrative material only when canon and scene timeline admit it. Don't reveal spoilers in recurring title assets.
7. Intros for live-action use coherent film language, not necessarily anime conventions. Trailer is a separate edited asset with factual clips from approved material; promotional assets never rewrite story canon.

## Persistent package contract (logical records; use actual Host APIs)
Store per series/season under stable approved IDs: identity (logo, font license, palette, layouts); opening (source audio WAV, lyrics, measured beat map, storyboard, exact approved master); ending (distinct music and approved master); soundtrack (leitmotiv/versions, location, action, mystery, romance, ambience, licensed stem manifest); credits (exact names and roles, approved card template); trailers (source shot receipts). Every immutable asset has ID, revision, sha256, media path, actual duration, sample rate/fps, rights/provenance, source receipt, approval status. Rendered candidate is not approved. Track which season revision the episode references. Resume from stored completed assets and unfinished phase; never regenerate accepted clips to acquire a different metadata record.

## Acceptance
Confirm all visible titles/credits exactly match authorized text with accents; no extra names, no copied imagery or recording. Check actual music continuity, purposeful visual beat coverage, no premature plot reveal, consistent character identity and script, no accidental background speech, captions legible for entire hold, opening/ending audio and video duration aligned. Store a separate technical report and final approval receipt only after actual local media validation. A pipeline without a verified soundtrack or deterministic title compositor is incomplete; report the exact missing capability rather than faking a finished episode.
`,
  'phoenix/skills/music-composition/SKILL.md':`---
name: music-composition
description: Direct original local score and songs with melody, harmony, rhythm, orchestration and provenance for films.
version: 1
---
# Composición y dirección musical local

## Brief and score plan
Specify project/season, purpose (opening, ending, character leitmotiv, scene underscore, tension/stinger), tone/arc, actual requested duration, meter, tempo or tempo map, intended key or modal color if helpful, dynamics, target ensemble, vocal language, lyrics, pronunciation, cadence and exact placement of silence. User-provided words remain literal unless alteration was authorized; choose original lyrics otherwise. Do not clone a named artist's voice, copy songs or use third-party excerpts without rights.

Write a coherent score: motif identity is a short original interval/rhythm idea, labeled with the character/world function. For theme development, vary instrumentation, register, density, rhythm or harmony without losing the motif. Use tension (suspension, dominant or chromatic color, unresolved cadence), release (resolution or tonic return), contrast (modal or harmonic shift), and intentional silence. Avoid constant loudness and a one-note "epic" texture. Use countermelody only where it doesn't compete with sung melody, line delivery or narrative clarity. A song can use intro, verse, pre-chorus, chorus, bridge, reprise and outro, adapted to its actual length; do not impose every section on a ten-second cue. Decide instrumentation by function: bass anchors harmonic/rhythmic pulse, harmony supports tension, lead carries motif, percussion drives motion, atmosphere controls space; reserve dense/bright layers for peaks. Character motifs can recur subtly in different scenes and ending versions.

Example original 90s plan: measured 4/4 at 120 BPM gives 45 bars; 5 bars introduction (10s), 7 bars verse/reveal (14s), 8 bars development (16s), 12 bars peak (24s), 8 bars reprise/climax (16s), 5 bars cadence (10s). This is a score sketch, not a measured beat map of a generated recording. Reassess actual waveform timing afterward. Let a slower emotional ending rework the original motif; don't reuse the opening's exact arrangement by habit.

## Engine eligibility/prerequisites (none are installed by this skill)
Use Qwen4 for music brief and lyrics, not for actual waveform generation. Only call an existing local audio tool whose schema and measured qualification admit the task. For initial ACE-Step 1.5 evaluation, choose official 2B turbo plus 0.6B planning LM (on RTX3060 12GB Windows, isolated, actual local backend only); SFT/1.7B and XL are separate unqualified candidates. No automatic downloads, dependencies, server startup or profile changes. Release the current GPU job through host ownership before another engine; return GPU after verified output and memory release. If no verified engine, retain brief and explicitly mark score generation pending. Do not use native MiniMax clip music as a replacement for the locked independent theme, and do not switch to a cloud music service.

Rights gates for monetizable production:
- ACE-Step 1.5 official repo and model card MIT, commercial use allowed subject to originality/other rights. Verify exact pinned component licenses.
- YuE v1 Apache 2.0 including weights, expensive on consumer hardware; YuE2 separate weight license CC-BY-NC with individual-creator exception, company commercial usage separate; no adoption without measured hardware + rights.
- MusicGen public weights CC-BY-NC4, exclude commercial. Demucs pretrained weights scientific-only per original author; use only independently licensed weights if ever approved, otherwise use genuine original stems or local deterministic mix. Stable Audio Open Community License conditional annual revenue/terms; verify model and rights before any adoption.
- FFmpeg and librosa CPU editing/analysis may use actual existing installations; record exact versions/build and license obligation when distributing them. Never report a latency, peak VRAM or quality as measured unless measured on this PC.

## Actual deliverables and checks
Preserve source WAV (not a heavily compressed intermediate), score plan, text/lyric sheet, original seed/model/version settings, license/source/consent receipts, cue sheet and actual waveform properties. Preserve produced stems only if actually supplied or separately verified; never claim separated stems from a stereo mix. Validate effective duration, no clipping, no unintended extra words, song phrases natural in Spanish if requested, stable voice, desired cadence, melodic coherence, intentional silence and lack of obvious replication of recognizable protected music. Transcription is only a lyric check, not music-quality proof. Mark model generation and final musical quality pending if unavailable; no invented audio.
Sources (license and capability facts): https://github.com/ACE-Music/ACE-Step-1.5 ; https://huggingface.co/ACE-Music/Ace-Step1.5 ; https://github.com/multimodal-art-projection/YuE/tree/YuE-v1 ; https://github.com/multimodal-art-projection/YuE/blob/main/MODEL_LICENSE ; https://github.com/facebookresearch/audiocraft/blob/main/model_cards/MUSICGEN_MODEL_CARD.md ; https://github.com/facebookresearch/demucs/issues/327 ; https://huggingface.co/stabilityai/stable-audio-open-1.0 ; https://librosa.org/doc/latest/ ; https://ffmpeg.org/legal.html .
`,
  'phoenix/skills/beat-synced-editing/SKILL.md':`---
name: beat-synced-editing
description: Measure actual soundtrack, design rhythmic edits, transitions, continuous audio and precise local master.
version: 1
---
# Montaje rítmico y sincronización musical

## Inputs
Approved or candidate soundtrack as a real local file, music brief, proposed duration, timeline fps, approved visual assets/anchors and actual video tool capabilities. Treat BPM from a prompt or metadata estimate as provisional. Do not claim exact beats when only a plan exists. Consult pinned existing filmmaking/edit-planning and final-mix; no external service.

## Algorithm and creative edit workflow
1. Measure real audio sample rate, samples, duration, channels and true dynamics using authorized local media analysis. Use librosa onset detection / onset strength and beat tracking (or equivalent validated local tool) to propose onset/beat times. Resolve half/double tempo, irregular meter and variable tempo by comparing audible accents and phrase boundaries. Distinguish detected onset from deliberate musical downbeat; flag unresolved timing or uncertainty rather than inventing a grid.
2. Build a cue map with actual time in seconds or integer sample index, confidence, event kind (section start/end, downbeat, accent, transition, silence, crescendo, refrain, hit, lyric boundary) and its dramatic meaning. Avoid mechanical cuts on every beat.
3. Make the storyboard from this map; design shot/action lengths that match musical phrases, allowing visual holds, reaction and movement through minor beats. Choose key hit frames for a reveal, logo or change; prelap audio can motivate a visual cut. Preserve exact spoken lines. Never force dialogue or movement to finish unnaturally just to meet a musical accent.
4. Convert audio seconds t to frame index round(t * fps); use absolute integer frame positions and absolute audio-sample boundaries round(frame * sampleRate / fps), not accumulated independent rounded durations. Final timeline must count each frame once, each boundary monotonic, no overlaps unless planned compositing and no audio clipping. At 24 fps and 120 BPM, ordinary beat spacing is 12 frames only if verified actual tempo is constant. For 90s at 24 fps exactly 2160 displayed frames; at 48kHz exactly 4,320,000 samples. H3 subclip sampling/retained-frame rules always follow the qualified Host; don't use these illustrative counts to override its source graph. Keep intentional jump cuts vs latent continuity distinct.
5. Preserve the same actual continuous score across the entire opening or scene. Separate dialogue/effects/ambience/music when genuine stems exist. Lower or mute music under speech and restore it smoothly, preserve room tone and intentional silence. Don't crossfade over a word, layer competing melodies, or invent fake stems. When native H3 audio contains unwanted generated score, ask the admitted renderer for no non-diegetic music in newly rendered material and use the approved independent score in editorial; do not destructively replace approved dialogue.
6. Render or assemble only with admitted tools. FFmpeg supports deterministic trim/concat, fades, volume envelope, amix and loudness/peak inspection; use the existing approved executable, not an installer. Lossless/near-lossless working audio and final audio/video render meet exact output parameters. Normalize only if needed for the delivery target; measure loudness/true peak and intelligibility, not a single one-size-fits-all gain. Never cut source files destructively.

## Evidence
Maintain event map and EDL, input hashes, integer frame/sample ranges, offset decisions, exact output fps/duration and checks for gaps/clipping/unintended black or frozen frames. Visually compare each important accent and title frame to actual waveform cue. If measured event error is unacceptable, adjust editable timeline only if it retains approved visual/voice; otherwise repair only the affected take through Host. Audio beat detection alone does not prove an imperceptible cut or musical quality.
Sources: https://librosa.org/doc/latest/generated/librosa.beat.beat_track.html ; https://librosa.org/doc/latest/generated/librosa.onset.onset_strength.html ; https://ffmpeg.org/ffmpeg-filters.html .
`,
  'phoenix/skills/title-motion-graphics/SKILL.md':`---
name: title-motion-graphics
description: Make accurate typography, titles, logos, opening reveal, ending credits and kinetic graphics without generative spelling errors.
version: 1
---
# Títulos cinematográficos y motion graphics deterministas

## Identity and editorial plan
Read the approved project identity/version if available: exact logo, legal/authorized font, palette, layout grid, visual world and title language. Do not copy a famous series' design or wordmark. Distinguish persistent show logo and season title master from episode-specific card and end credits. Plan titles as literal structured text separate from generated visual plate. Treat user names, accents, capitalization and typography requirements as data; never ask a video model to guess exact names or lettering.

## Design workflow
1. Establish legible hierarchy (show title, subtitle/episode number, optional author/role); prioritize by size, baseline, spacing, contrast and safe title margins. Pick suitable licensed typefaces (one or two families, weights and glyph coverage sufficient for the language); record font file hashes and license. Use consistent brand palette and avoid outline/glow clutter.
2. Design an opening reveal using negative space, visual motif, silhouette or reveal of a prop to prepare title. Place graphics after an intentional musical or dramatic accent and hold long enough to read. Let music end or cadence with title. Anime vs live-action changes treatment, not wording. Ending credits reserve visual space and are quieter; a repeated title effect cannot hide credit legibility.
3. Animate independent text elements in a deterministic local compositor using real keyframes for x/y position, opacity, scale, rotation, easing and masks. Kinetic typography serves meaning: reveal by word or phrase at an appropriate rhythm; do not move more than people can read. Constant visual baseline, consistent safe margins and readable final resting state. Keep logo transparent asset, background plate and text tracks separate so edits never require new H3 renders.
4. Use approved local text rendering (existing deterministic graphics tool or FFmpeg text/image overlays with authorized font) only if its actual capability is confirmed. Avoid shell-authored unsafe escaping or arbitrary remote templates; all visible strings passed as data. For long multi-language credit lists, use reliable Unicode shaping/rasterization; test exact rendered diacritics, quotation marks and line breaks. Preserve exact content; don't transliterate to dodge a missing glyph. Fix font or layout. Generate visual plates with Qwen-Image / MiniMax only for imagery where text is not required.
5. Define cue/frame windows using absolute measured musical timing (see beat-synced-editing). Render persistent logo reveal package once, reuse its approved master. Make separate episode cards and credits without invalidating other season artwork. Trailer/thumbnail extracts use approved assets, no false depictions of the story.

## Output and verification
Record exact title and credits manifest (text, roles, spelling, approved language), fonts/rights, keyframe timeline, visual source hashes, actual final frame numbers, version, approval receipt and reusable masters. Compare every rendered string against authoritative input via OCR or visual inspection plus deterministic compositor confirmation; OCR alone may misread stylized font, and is not proof of text correctness. Inspect final hold and motion sample frames for safe margins, contrast, cropping, legibility, flicker and audio sync. If deterministic renderer is absent, preserve plan and report graphics pending; never deliver a misspelled generated title as certified. Do not change existing GPU profiles or install a compositor automatically.
Sources: https://github.com/AlterLab-IEU/AlterLab-FC-Skills ; https://github.com/MRCalderon3D/everything-ai-filmmaking ; https://ffmpeg.org/ffmpeg-filters.html .
`,
}
