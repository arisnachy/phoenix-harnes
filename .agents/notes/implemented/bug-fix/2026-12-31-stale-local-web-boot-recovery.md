# Agent Note: recover an obsolete local web boot revision

Status: implemented

English | [中文](2026-12-31-stale-local-web-boot-recovery.zh.md)

## Problem

After a managed Desktop update, a previously open browser page referenced an immutable client bundle revision that the new Host no longer served. The visible boot page reported a plugin failure; the old page never mounted a usable workspace or registered its presence. The current root and its current bundle were reachable, but retrying the old bundle could not restore consistency.

## Decision

Before the native local UI mounts, record actual script-load errors, or the exact missing parser-preloaded bootstrap error. Read only the fixed same-origin root, bypassing caches and rejecting redirects, non-HTML or oversized responses. Parse one inert Host graph injection and require a canonical failed module with a changed revision in a new graph. One session-storage-guarded reload per failed boot is permitted only without unsaved inputs. A completed mount clears the guard. Otherwise keep the real diagnostic and offer a deliberate safe retry, localized for Spanish when configured. Worker or custom transport bytes remain under their own owner.

## Alternatives considered

Retrying the identical bundle could never address a removed revision; fetching a replacement script without reloading would mix factories and incompatible graph versions. Unconditional recurring reloads could erase drafts or loop forever on a real implementation defect. The bounded verified page reload restores a consistent graph while preserving real failures and user input.

## Consequences

The helper covers the stale plugin graph failure when the shell is able to run; a page that predates this helper may need one deliberate refresh and a missing shell script is outside this recovery path. Integrated regression tests cover the exact obsolete revision, malformed or oversized root, remote or redirected response, transport failures and draft preservation. In isolated real Chromium, stale 404 then fresh revision mounted in two navigations, persistent 404 stopped after one retry, unrelated graph change did not reload, and a draft survived untouched. All requests were intercepted to the deterministic fixture, not the personal browser or live Host.
