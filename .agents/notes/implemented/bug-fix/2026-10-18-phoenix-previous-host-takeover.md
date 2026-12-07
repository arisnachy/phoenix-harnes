# Agent Note: Previous Windows Phoenix Host takeover

Status: implemented

English | [中文](2026-10-18-phoenix-previous-host-takeover.zh.md)

## Problem

Prior startup could not retire an existing Host supervised from a detached `phoenix-runtime-*` directory or from the same official checkout, because the older handoff implementation required a different older official Git checkout.

## Decision

The update now recognizes the durable root and runtime namespace derived from the checkout Git common-dir hash. It preserves owner, command-line, TCP listener, supervisor and PID creation-time checks. A recognized associated installed Phoenix.exe shell is closed before retiring its Host. Other applications retain their ports.

## Alternatives considered

Requiring a different official checkout was rejected because a detached runtime can belong to the same checkout. Terminating a listener based only on port ownership was rejected because it could stop another application; takeover still requires the existing ownership and process checks.

## Consequences

Phoenix can retire a verified Host associated with its checkout across the runtime layout transition while unrelated listeners and applications remain untouched.
