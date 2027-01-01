# Ask Studio: session-authorized image options (first vertical slice)

English | [中文](2027-01-01-ask-image-options.zh.md)

The owner approved richer visual comparisons in Ask Studio. This first slice adds a real raster thumbnail beside an option, not a new file/browser access channel. It complements existing palette and comparison visuals; labels and answer protocol remain unchanged.

## Design

- Model supplies only `{kind:"image",attachmentId:"sha256:<64 lowercase hex>",caption?:string}`. No URLs, file paths, data URIs, style fields, dimensions, or media bytes. A successful native `read_image(for_question: true)` result explicitly exposes its opaque attachment ID in the model-visible envelope so the model can reuse that image. The actual file remains governed by the existing read-image admission path.
- Before delivering a question, the native UserQuestionService must validate each preview against the exact live calling root agent's currently visible durable session surface: only direct user messages or successful finalized tool results, not raw deltas, shadowed history, injected private context, another session, or file references masquerading as images. IDs must resolve to PNG/JPEG/WebP with positive safe integer size and dimensions (at most 2 MiB, max edge 2048, max 4 Mi pixels). Allow at most six image options including repeated references and 12 MiB summed across the request. Unavailable refs fail with a recoverable error, no question sent. No new file permissions.
- Client uses the existing scoped `SessionFace.readAttachment` on the framework session matching the pending question carrier. It verifies the returned raster metadata and byte length before creating a blob object URL; revoke the URL on unmount/replacement, ignore late arrival after unmount and show a readable fallback with the option label/caption. No click links or external requests. Existing label/choice, sensitive flags and human-required deadlines are unchanged. No automatically fabricated consent.
- This release candidate will cover Desktop and responsive web. Android native choice rendering is a separate follow-up; older clients retain ordinary labels and descriptions, never receive executable content. Do not claim physical mobile image-preview support until a real native test.

## Acceptance

Valid image from the same finalized visible message is admitted. Unknown, foreign-session, shadowed, raw-chunk, injected plugin, non-raster, unsafe ID, oversize or excessive images are refused before provider invocation. Exact read_image model envelope exposes only its existing immutable ID. A real client test proves blob thumbnail rendering, cleanup, error fallback and unchanged selection answer. Timer/sensitive tests remain. No new external action or GPU workload is needed.

Compatibility: after original Host admission, project image visuals to the additive wire-only option field `imagePreview` on both initial delivery and reconnect. Old strict parsers strip this unknown field instead of rejecting the whole request. New parsers validate it and reject competing visual fields. The web composer pairs comparable image cards side by side when the seat allows and stacks them when narrow.
