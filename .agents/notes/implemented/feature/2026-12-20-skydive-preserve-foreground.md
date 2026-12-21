# Agent Note: Skydive background focus suppression

Status: implemented

English | [中文](2026-12-20-skydive-preserve-foreground.zh.md)

## Problem

A background computer task must not activate its target and interrupt the user’s foreground window.

## Decision

The Windows computer driver resolves the authorized target but reports activation skipped when PHX_NO_ACTIVATE is set to 1. This happens before restoring a minimized window or calling the foreground APIs. An explicit foreground focus without the flag still restores and verifies its target. Input guards still reject mismatched foreground windows rather than redirecting input.

## Consequences

Background work preserves foreground focus; explicit foreground requests still activate the target.

## Alternatives considered

**Always activate the target.** This interrupts foreground work. **Never activate it.** This breaks explicitly requested foreground actions.

## Verification

The native PowerShell driver compiles and the focus regression checks that the guard precedes SW_RESTORE. Promote the verified MAIN tree to STABLE rather than applying an independent focus patch to STABLE.
