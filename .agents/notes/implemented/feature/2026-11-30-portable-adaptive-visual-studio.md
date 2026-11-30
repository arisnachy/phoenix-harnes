# Agent Note: Portable adaptive visual studio

Status: implemented

English | [中文](2026-11-30-portable-adaptive-visual-studio.zh.md)

## Problem

The existing visual studio edits layout metadata but cannot preview narrow layouts deliberately or export a standalone prototype.

## Decision

The existing AdaptiveVisualStudio offers a searchable visual component library with accessible selection, local viewport presets and exports the current VisualBoard as standalone responsive HTML. The export escapes metadata, contains no scripts or remote assets, and declares a restrictive content security policy. It is a design prototype, not a deployed application or a data export.

## Alternatives considered

**A separate application builder.** It would duplicate the existing adaptive registry and visual command path.

**Export executable model-generated code.** That introduces execution and permission risks before the application runtime is ready.

## Consequences

The browser can download a portable prototype without dependencies or secrets. Connected data, business logic, multi-screen packaging and deployment remain separate capabilities. The visual-kit client tests cover viewport selection and exported markup.
