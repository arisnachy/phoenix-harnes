# Portable geometry and offline game rendering

Status: implemented

English | [中文](2026-12-13-studio-rendering.zh.md)

## Context

Manual triangle arrays made curved shapes expensive to author. The web renderer used a fixed eye vector. Blender used picker values as linear colors and changed exposure as objects scaled. Game Studio required each Canvas title to handle display density and animation timing independently.

## Decision

Expand ordered elliptical sections into capped triangles before existing geometry validation. The scene format stays at version 1. Rotate the eye vector with the view and use analytic studio reflections in WebGL. Use linearized sRGB, scale-aware lights and sharp cap boundaries in Blender.

An explicit HTML comment requests the offline Phoenix2D library. Validate gameplay markup separately so the helper alone cannot satisfy the script requirement. The library owns neither the game rules nor external assets.

## Consequences

Profiles consume the existing scene vertex budget. Existing games without the marker keep their original runtime. The visual review covered an interactive WebGL model and a Canvas flight game. Blender executable rendering requires a local Blender installation.
