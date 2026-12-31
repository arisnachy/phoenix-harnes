# Agent Note: private local mobile messaging notifications

Status: implemented

English | [中文](2026-12-31-private-mobile-messaging-notices.zh.md)

## Problem

The optional native notice job could check only Finix notices every 15 minutes, and the separate reply watcher was a one-shot full chat read. Users need timely private notifications for committed replies, material notices and deliveries, including when Android is in the background, without introducing a Firebase or other notification relay.

## Decision

Use the existing authenticated, TLS-pinned private mobile link. Add an exact, minimal signed session-read projection with separate monotonic cursors for completed public replies, verified native notices and qualified deliveries. The prospective preview is a separately signed, exact latest sequence, limited to safe plain text; no full chat, unpublished progress, internal reasoning or arbitrary session access leaves the background projection. Exclude preambles with a later tool call or result, interrupted turns, unverified notices, raw URLs and incomplete code blocks. Validate authorization again at dispatch.

Android users explicitly enable the visible remoteMessaging foreground service and choose whether to show the message preview; the public lock-screen version remains generic. A persistent low-importance connection card has a Stop action. Reuse existing notification channels and respect their settings, system permission, foreground/call ownership and battery-saver mode. Baseline on opt-in or a changed binding, retain separate durable cursors, and do not mark a prospective alert seen until its card is successfully posted. The old optional watchers stop only when the new mode is accepted. The OS-managed periodic job remains a fallback. Offline waits back off; three consecutive rejected cursor reads pause fast polling without forgetting the pairing or disabling the fallback. A stale preview does not constitute a rejected cursor. UI distinguishes a running notice service from verified access.

## Alternatives considered

**Cloud push provider.** Rejected by the owner; no Firebase account, SDK, token distribution or external notification relay is required.

**Hidden always-on worker or unrestricted foreground reads.** Avoid unnecessary private data, duplicate notifications and battery use. Respect Android's background rules; normal fast delivery is not a guarantee of delivery during deep Doze, force-stop, offline or denied permissions.

## Consequences

The signed APK can update in place with the existing identity and links intact. Native tests cover independent cursors, scope, privacy, recovery, calls and notification settings. An isolated Android emulator with the screen off demonstrated genuine reply, native notice and delivery cards with private previews and generic public versions using a synthetic local fixture. Physical-phone Tailscale and deep-idle performance are not certified by this test.
