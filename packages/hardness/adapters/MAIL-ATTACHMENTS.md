# Native outgoing mail attachments

PHOENIX attaches an exact visible native website/canvas or supported source-file
receipt from the current conversation. It never reads an arbitrary filename or
URL or pastes source into the message body. Other artifact formats, arbitrary
local files, outgoing thread replies and attachment drafts remain unsupported
unless their own verified workflows are implemented.

Gmail sends a separate MIME attachment after the existing exact one-time review.
AgentMail reviews sender, recipient, subject, body, filename, MIME, byte count
and SHA-256. The native tool mints an opaque one-use private grant only after
review and a current receipt recheck. The runtime consumes that grant, validates
the entire inline serialized request (at most 6,000,000 bytes), and durably
retains the same bytes and provider idempotency key for recovery. No URLs,
external upload fallback, alternate sender or body-only retry are inferred. An oversized inline request is rejected before approval/dispatch, with a clear option to use the already-connected Gmail only after explicit sender approval or to approve an optimized export retaining the original.

AgentMail attachment delivery uses `owner-attachment-outbox-v1.json` rather
than the legacy `owner-outbox.json`. The newer runtime first records an ordinary
legacy `ambiguous` non-send reservation, with the same key and a deterministic
SHA-256 over the intended message and attachment identities. The marker has no
provider receipt; it is explicitly not a delivered message. An older runtime
loads the marker through its existing parser, refuses different same-key
content, and skips ambiguous rows during flush. A second-file write failure
leaves the marker, never a downgraded outgoing email. A later exact authorized
retry can complete admission, while changed payloads or missing/conflicting
markers fail closed. The newer sender rechecks the physical marker each attempt.

The reservation temporary file is synced before atomic rename and reread from
disk. This qualifies normal process restart and rollback; it does not claim
power-loss-safe directory metadata on every Windows filesystem. Old software
cannot understand a new independently generated call key; a fresh request is
not a replay and requires the current release with its own review. Retention
is bounded: 128 rows, 32 MiB attachment data budget, and 48 MiB physical file
budget, without silently deleting evidence. Full budgets require explicit
owner review, not a retry without attachment.

The conservative intent guard recognizes explicit file-send requests and short
recipient clarifications only while the nearest attachment task remains
unresolved. An unrelated user request or cancellation ends that association.
Only a successful exact attachment send closes the pending file intention; a
successful text-only send does not. This is a safety/routing guard, not consent.
