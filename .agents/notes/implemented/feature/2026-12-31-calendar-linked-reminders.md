# Agent Note: verified calendar-linked reminders

Status: implemented

English | [中文](2026-12-31-calendar-linked-reminders.zh.md)

## Problem

A correctly confirmed calendar appointment still required a separate user request to schedule a local notice. An independently scheduled notice could become stale if an appointment moved, was cancelled, or was associated with a disconnected account.

## Decision

A complete human review of google_calendar_create_event includes the default private Phoenix notice 30 minutes before the appointment. The user can change the lead time in whole minutes (0–10080) or opt out. After the exact native calendar write and receipt have been verified, the Host creates one durable, owner-bound local notice keyed by the account, calendar, and event identity. The operation never creates a second calendar event because local scheduling failed. An explicitly non-native connected account can still create the reviewed event, but reports linked scheduling as unavailable.

At delivery, the Host revalidates the primary account identity and the exact event through an authorized read-only native transaction. It moves or suppresses the notice if the appointment has moved, was cancelled, ended, or cannot be confirmed. A delayed background refresh must not restore a revoked grant or overwrite a replacement account. Authorizations, raw tokens, and the scheduler are not model tools. Delivery is literal to the owning chat, without an LLM or a new Calendar mutation. The notice displays the provider-confirmed wall-clock time and offset in Spanish, while the ledger uses exact UTC instants.

## Alternatives considered

**A second independent reminder tool call.** Rejected because it could be lost, duplicated, or bound to the wrong account after a restart.

**Deliver from the original calendar receipt alone.** Rejected because the original appointment can change. The runtime must confirm the same event rather than notify from stale data.

**Refresh in an unpinned background request.** Rejected because the connection can be revoked or replaced while a refresh is pending. Only a read-only, pinned, conditionally committed native grant is eligible.

## Consequences

The owner obtains a durable notice for a verified event, with an explicit receipt if local scheduling is unavailable. A non-native connector has no verified association, and uncertain provider operations do not justify a second write. Existing Calendar alerts remain unchanged. This feature does not claim physical-device delivery while Windows sleeps or the phone is offline.

## Testing

Synthetic broker, exact-account identity, registry, ledger, and Host AgentLoop integration tests cover the review boundary, revoked and replaced grants, opt-out, deduplication after restoration, provider movement and cancellation, local scheduling failure, literal Spanish time and offset, and delivery without an LLM to the exact owner. The tests do not create real Google appointments.
