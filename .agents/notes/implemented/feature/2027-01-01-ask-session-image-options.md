# Agent Note: session-authorized image options in Ask

Status: implemented

English | [中文](2027-01-01-ask-session-image-options.zh.md)

## Problem

An option can describe a visual decision but could not show an existing image. Accepting model URLs or filesystem paths would turn the question composer into an unrelated media-access channel.

## Decision

The native question protocol adds a bounded image visual with an opaque SHA-256 attachment ID and optional caption. The Host authenticates the exact live root and admits only images in currently visible finalized direct user messages or successful tool results. Reject unsupported or oversized images and excessive options before provider invocation. The opt-in native read_image envelope exposes the existing ID, without changing normal output. Web uses the existing session-bound attachment RPC, checks returned metadata and raster signature, and disposes temporary blob URLs; a readable text fallback retains the original label.

## Alternatives considered

Remote URLs and paths were rejected because they introduce new access and disclosure surfaces. Embedded media bytes were rejected because question payloads must remain bounded. Model-supplied MIME and dimensions were rejected in favor of session metadata.

## Consequences

Native web users can compare actual authorized PNG/JPEG/WebP images, without modifying answer semantics, deadline policy, or file permissions. Native Android parity and physical device verification remain separate. The image size is capped at 2 MiB and each edge at 2048 px; at most six options across a question batch.

## Testing

Service admission tests cover exact session authority, safe limits and denied provenance. Read-image tests cover explicit ID exposure; browser component and attachment loader tests cover authorized blob lifecycle, format validation and text fallback. A keyless browser case exercises the exact production web composition with synthetic images.

An older client must not lose the entire question when its strict native visual union does not recognize the image variant. The Host therefore projects the admitted image to the additive option wire field imagePreview at initial send and reconnect, leaving the legacy visual field absent. Strict older readers strip the unknown field and can answer the same labels. The current client renders a compact responsive comparison grid; initial/replay RPC and real Chromium tests prove the distinction.
