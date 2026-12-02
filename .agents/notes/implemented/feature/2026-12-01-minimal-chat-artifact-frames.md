# Agent Note: Minimal chat artifact frames

Status: implemented

English | [中文](2026-12-01-minimal-chat-artifact-frames.zh.md)

## Problem

Persistent buttons and repeated borders compete with the tables, charts, and drafts presented in chat. Narrow screens give these controls a second row before showing the result.

## Decision

Use a single thin frame with a short title and an overflow menu for optional result actions. The shared menu supports pointer, touch, and keyboard interaction. The expanded view uses the browser dialog to keep the result within the viewport and restore focus on close. Editing controls belong alongside the editing interaction.

## Alternatives considered

An always-visible row of icon buttons keeps some actions one click away at the cost of width and visual hierarchy. An action row revealed only on hover makes the same commands harder to find on touch devices. The overflow trigger remains available in the title row.

## Consequences

Optional commands take one additional step from the inline view. The frame stays compact at rest, and the menu lists the operations available to the result. Existing renderer and download paths retain ownership of their content and permissions.
