# Agent Note: Local H3 authoring preflight

Status: implemented

## Problem

The scene parser can silently discard a second cast or anchor marker, overwrite equivalent named identity assets, or pass authored reference socket numerals and dialogue wrappers to MiniMax. The renderer then consumes an ambiguous plan before human review.

## Decision

The Niko timeline entry validates authored structural fields together before the preparation or rendering lease. Stable normalized character names bind to reference assets; only the compiled H3 prompt assigns positional reference tokens. Silent voice cards are advisory, while conflicting identity assets and reserved tokens are errors. Editorial duration still follows the existing raw 158-frame sampler clock, 22-frame continuation overlap and independently trimmed cuts.

## Alternatives considered

**Install another graph with an independent timeline.** That duplicates the verified local director and allocates references before the existing resumable plan can enforce authority.

## Consequences

Invalid plans report all deterministic authoring defects before creating a reference or video. Existing valid plans retain their clocks and plan fingerprints; a two-cut eight-second editorial master retains 96 frames per cut. Actual visual consistency still requires the existing vision verification and production run.

The reference and cast checks are an independent TypeScript adaptation of ideas from [ComfyUI-MiniMaxDirector at the pinned revision](https://github.com/imbutus/ComfyUI-MiniMaxDirector/tree/dc38ef9c5ec9f905e81d548fa14ec7aff8f92bfd) (MIT, copyright 2026 Petr Zenin). No external Python, services or graph nodes are loaded.