# Agent Note: Swift Academy prefix checkpoints

Status: implemented

English | [中文](2026-12-31-academy-prefix-cache.zh.md)

## Problem

On Windows with Q4 Lite 0.1.94 and Swift Academy 185, changing a final question after a 23,679-token input caused three full reads. More free RAM permitted parking but did not create a usable intermediate checkpoint.

## Decision

At supervisor startup, migrate only the exact legacy profile digest. Keep a sibling .before-prefix-cache.bak file. Existing custom profiles stay unchanged. An owner with a matching layout and runtime can explicitly run node scripts/phoenix-academy-cache.mjs --apply. Changes take effect on the next engine start. No weights, machine paths or profile contents are shipped.

## Alternatives considered

Spreading checkpoints alone and reducing layer-major block size alone failed to produce reuse in the probe. Preserve the memory floor and model settings. Disable layer-major prefill on this profile, spread checkpoints every 8192 tokens with a tail checkpoint, and skip parking requests shorter than 1024 tokens.

## Consequences

In a local Strata streaming probe, the two subsequent requests reused 19,730 tokens and first visible output took 2.588 and 2.576 seconds. Cold input still took 11.579 seconds. These timings do not measure Desktop or guarantee a speedup on other workloads. To roll back, stop Strata and copy the backup over the profile, retaining the backup to suppress migration. Run node --test scripts/phoenix-academy-cache.test.mjs to check overrides and rollback.
