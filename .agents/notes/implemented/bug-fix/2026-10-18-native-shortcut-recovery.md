# Agent Note: Native desktop shortcut recovery

Status: implemented

English | [中文](2026-10-18-native-shortcut-recovery.zh.md)

## Problem

The installer contains an interactive Windows native shell with WebView2, a single-instance window signal, and an existing Phoenix backend attach path, but the repository shortcut overwrote its launch target with a permanently visible PowerShell window. Users with a supported native install consequently lost the embedded desktop experience and saw a misleading legacy-EXE rejection message.

## Decision

The canonical shortcut now chooses only a version 1.0.20+ installed Phoenix.exe and gives it the durable checkout pointer. On source-only machines, the supervised PowerShell launcher remains supported but hidden. A repeated source-only launch reopens a compatible running Web UI instead of competing for TCP port 3080. Direct `ChatGPT/Phoenix` checkouts are now discoverable from the native shell.

## Alternatives considered

Using the source-only PowerShell launcher for every install was rejected because supported native installs should retain the embedded desktop shell. Terminating whichever process owns port 3080 was rejected because it could stop an unrelated application.

## Consequences

The shortcut selects a supported native shell when present and preserves the hidden supervised browser fallback for source-only machines; the existing updater remains responsible for runtime switching and rollback.

## Verification

Windows acceptance: a supported installed EXE opens an embedded window; a source-only shortcut opens the default browser with no visible console; a second click reopens Phoenix; and missing/stale EXEs never replace a working source launch. The existing updater still owns runtime switching and rollback; no arbitrary occupied port is terminated.
