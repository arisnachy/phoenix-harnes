# Agent Note: preserve cross-client call provenance

Status: implemented

English | [中文](2027-01-01-cross-client-call-provenance.zh.md)

## Problem

The model receives the actual current human message transport, but an inconsistent Host RPC message carrying a historical liveCall marker was incorrectly described as an authenticated Android call. The Host API does not set that mobile marker; paired Android submission is the trusted source. In addition, older mobile session fixtures omitted required model provenance, so the current public-content projection failed eight synthetic tests before exercising the intended assertions.

## Decision

Use the standard Host-specific origin instruction for every Host RPC message, regardless of an incompatible call marker; only the genuine mobile transport may request the existing call-specific spoken opening. Never infer actual device presence, physical location or additional authorization. Keep the current-turn provenance logic. Restore mandatory assistant source fields in the ten historical fixture rows and add a canonical model-produced synthetic message showing that explicit private-reasoning tags never reach public phone chat or spoken output. The production public-content filter is unchanged.

## Alternatives considered

Treating a legacy Boolean as proof of a paired phone would misattribute the user. Inferring a previous turn's source for a background plugin wake would guess where the user is. Relaxing the public content filter to accommodate malformed fixtures would weaken privacy. None is needed.

## Consequences

Cross-device human steering continues work using the latest verified origin, while a subsequent plugin wake does not inherit it. Host RPC does not silently become a paired call. Genuine Android call behavior and authorized media, public progress and notices remain intact. This is synthetic protocol qualification, not a physical phone or real-time audio test.

## Testing

The incompatible Host marker test fails before the correction; the cross-client steering and subsequent plugin wake test passes. The corrected agent loop passes 615 tests across 29 suites. Mobile session tests originally fail 8/17 due to malformed fixture source, then pass 18/18 including the new local-model privacy regression. The full mobile Node lane passes 66/66, and native notice and cursor Vitest suites pass 6/6. Scoped lint and whitespace checks pass. None of these tests reads user messages, starts a physical call, requests additional permissions or changes production state.

## Required regression lane

The 66 Node mobile tests were not included in the protected Windows build gate, allowing malformed fixtures to survive. Add a named required mobile-contracts gate to both Windows blocking and complete aggregates, dependent on the corresponding successful built runtime. The existing guard executes this aggregate; no workflow permissions, bypasses, exclusions or prior checks change. The new local script uses two Node test workers. Two gate-graph tests failed before the addition; the full gate-graph suite then passed 60 tests with one platform-specific skip and the exact named command passed 66/66.
