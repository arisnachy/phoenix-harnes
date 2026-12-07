# Agent Note: A separate local Finix conversation

Status: implemented

English | [中文](2026-12-07-finix-local-private-conversation.zh.md)

## Problem

The existing companion composer belongs to the mission feed and depends on a Kira session. A direct conversation needs its own history, explicit workspace, and unambiguous receipts without changing the main composer.

## Decision

The workspace registry binds a reserved session to each workspace. A dedicated pane opens only after the opted-in local Host confirms availability for the ordinary conversation's confirmed workspace. The pane uses the separate Finix route and shows text, execution state, and a durable admission receipt independently. An uncertain send is retried with its original attempt identifier. The Host projects only bounded direct conversation rows with attributable local answers.

The route is disabled by default. The supported deployment is a private machine with a literal IPv4 loopback listener and no trusted remote hosts or forwarding proxies; the browser authority check is not a substitute for authentication on a shared machine. The direct session uses a fixed local provider with no generic tools enabled. The existing mission feed and workspace list do not expose the dedicated transcript.

## Alternatives considered

Reusing Kira's ordinary composer risks sending private text to the wrong recipient. Reusing the generic session bus would publish facts about the reserved session. Exposing a general remote API would require a separate authorization design.

## Consequences

Closing the dock preserves the draft while that workspace stays selected; changing workspace does not carry private text to the next space. An accepted message is not reported as a completed answer. This route does not replace the existing Kira mission handoff, nor does it promise voice, remote access, or compatibility with every local engine.

Finix admits at most one distinct unclaimed prompt at a time so the shared loop cannot batch two private drafts into an unattributable answer. An already-recorded attempt still returns its original receipt. When the queue is full, the Host explicitly declines the new draft: it remains editable and can be resent manually after the previous prompt is claimed.

On orderly Host shutdown the private Agent preserves an accepted draft that has not entered a turn. The first authorized re-open releases that one retained message without adding a new inbox item, and a retry receives the original receipt. An availability probe does not resume inference, and a turn already claimed before interruption is shown as incomplete or partial rather than automatically executed again.

An explicit click can read a completed reply with the local Kokoro provider. The renderer sends only workspace and receipt identities over the private channel; the Host resolves the confirmed answer and never falls back to another voice or sends speech automatically. Stopping playback or leaving the private space cancels the request.
