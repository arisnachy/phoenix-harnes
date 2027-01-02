# Agent Note: Android conversation copy and mixed panels

Status: implemented

English | [中文](2027-01-02-mobile-copy.zh.md)

## Problem

A single unsupported child exposed the entire panel as JSON. Normal polling only covers 100 messages.

## Decision

Render read-only children individually.
Request older public messages only for explicit copy actions.
Place the accessible copy icon after all message content, including figures.
Use a signed session read cursor, preserve the binding, and discard incomplete downloads.
Offer a user-selected text file when the clipboard is too small.

## Alternatives considered

Increasing every poll size would slow normal chat. Raw session exports would include nonpublic data.

## Consequences

The phone requires an updated Host to copy full conversations. Attachments are represented by labels.

Android 0.34 supports continuous selection across paragraphs and cards, and wraps two-column tables. Research prioritizes independent publishers and rejects maintenance placeholders.
