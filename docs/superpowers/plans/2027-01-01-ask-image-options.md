# Ask Studio image option previews Implementation Plan

English | [中文](2027-01-01-ask-image-options.zh.md)

> REQUIRED: implement sequentially using test-driven development and verify each vertical layer. No second release while #2902 is pending.

**Goal:** Show actual authorized raster comparison thumbnails in the question options while preserving the existing decision protocol.

**Architecture:** UserQuestionService is the authorization gate. Image IDs are validated against the caller's current finalized visible surface; the web client uses its existing session binding and attachment RPC to load scoped bytes. No new media routes or model-supplied content.
**Spec:** docs/superpowers/specs/2027-01-01-ask-image-options.md

## Global constraints

Exact sha256 ID, PNG/JPEG/WebP, max 2 MiB per image/max 2048 edge/4 Mi pixels, six image options including repeated references/12 MiB per request; no cross-session IDs, no paths/URLs/raw bytes, no sensitive auto-consent; no GPU/inference or cloud writes. Legacy labels and selected answer values remain stable. No native Android claim until physically qualified.

## Review focus

- Input ID/shape invalid, unknown fields or URL/SVG/oversize -> refuse.
- Same ID in a different/hidden/shadowed/replaced event or internal injection -> refuse.
- Current visible tool result but failed result flag -> refuse.
- Missing client binding or stale carrier/late load -> fallback, no leak; release object URL.
- Human-only/sensitive questions and timer behavior -> unchanged.

## Tasks

1. Host admission, schema, and model discovery. RED service tests in packages/interaction/user-questions/tests/user-questions.spec.ts using exact live root and session surface fixtures with success, denial, wrong source, invalid metadata, limits. Add image variant to types.ts with bounded ID validator; use surface.nodes and events to find successful finalized direct user/tool image references; reject invalid images before provider invocation. Add model ask schema image kind/attachmentId in packages/interaction/tool-ask-user/src/index.ts and errors; read_image formatImageReadOutput includes existing opaque ID only with for_question: true, with updated focused tests. GREEN service/tool/read_image tests.
2. Native web question preview. RED UI tests in packages/client/ui-user-questions/tests/user-questions-composer.client.spec.tsx: valid blob, loading/fallback, selected label unchanged, cleanup and stale session. Use existing scoped SessionFace.readAttachment via client plugin registration; validate matching carrier/runtime session and returned reference/data, use object URL lifecycle. Extend OptionVisual, compact CSS and localized fallback. GREEN UI/runtime tests.
3. Verify all relevant host/client types, catalogs, pairing and lint, real isolated Chromium Ask test with a synthetic locally generated raster image and no user private data. No external writes or GPU. Publish only after #2902 reaches MAIN/STABLE/actual Desktop. Document Android native parity separately.

4. Compatibility and visual quality: add a wire-only optional imagePreview so strict legacy readers retain labels on initial push and reconnect. Prove the legacy decoder and normal answer flow, malformed references, and real Chromium layout; compile both Host and client plug-in libraries before browser verification.
