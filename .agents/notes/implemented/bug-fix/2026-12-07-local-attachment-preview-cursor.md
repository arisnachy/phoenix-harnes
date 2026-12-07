# Agent Note: Resume local attachment previews at an exact byte cursor

Status: implemented

English | [中文](2026-12-07-local-attachment-preview-cursor.zh.md)

## Problem

A local request can show a short file preview but omit the continuation arguments. A byte limit can cut through a UTF-8 character, and the displayed text can be the second file even if the first file is binary. Guessing the offset or ordinal can skip evidence or read the wrong upload.

## Decision

The Pi adapter projects a continuation using the reader's actual next byte and the one-based ordinal among all files in the active human message. Local completions share a preview budget of one eighth of the active context window in bytes, at most 4 KiB. Small files pay their actual size first; longer text previews divide the rest, honor the configured per-file cap, and retain a minimum page size so the UTF-8 cursor can advance. The regular local preflight still rejects requests whose full framing exceeds the available context. The adapter adds the cursor only for a bounded, truncated UTF-8 preview when the local request offers the existing paging tool and the file is within that tool's limits. The tool still verifies the active local step and the permissions pipeline still decides whether to execute the call.

## Alternatives considered

Sending the entire original in the first prompt can overflow the local context. Advancing by the preview limit instead of by the returned cursor can skip bytes. Adding a filesystem path or attachment ID would broaden the reader's scope unnecessarily.

## Consequences

The model can resume from the preview without guessing or gaining authority over another file. The request budget reserves the continuation only for qualifying active local uploads. The assembled headless example verifies the cursor and tool result using a synthetic transport with no network. This does not guarantee exhaustive review, increase the physical context window, change cloud routing, or remove the need for measured validation with a real model.

Opaque `.bin` files labeled `application/octet-stream` use only a bounded printable prefix in local requests, not the total file size as prompt text. The receipt marks the uninspected bytes even when the prefix contains no printable text. The durable store still verifies the full attachment digest and length. PDF, Office, text, and cloud conversions retain their existing paths.

The local file store now verifies the durable object in 64 KiB stream chunks and retains only the requested UTF-8 byte window before decoding. Changes outside the requested page still invalidate the digest. Cancellation or the end of the caller's local step prevents release of the page. The entire file is still scanned for integrity; this bounds memory, not disk I/O. The first truncated local text preview uses the same stream and cursor, even before the reading tool is discovered. Cloud, document and whole-file projections stay on their previous paths. If identical bytes are presented under a non-text alias, the verified full read serves both projections.

Local request preparation permits at most two simultaneous durable-file reads per request. A failed or canceled scan cancels its siblings and does not start remaining files, while the successful projections still follow message order. Cloud reads use the previous scheduling.
