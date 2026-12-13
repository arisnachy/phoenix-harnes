# Agent Note: Finix gestures and depth

Status: implemented

English | [中文](2026-12-13-finix-motion.zh.md)

## Problem

Flat shading made Finix hard to read at chat size. The old character could tilt but could not turn around.

## Decision

Use a local articulated 3D character on the welcome screen and in active task indicators. Preserve the existing SVG activity accessories, gallery, holiday calendar and accessible controls. Show the shaded SVG character until the first rendered frame. Suspend rendering when hidden and honor reduced motion. Pointer position affects the gaze locally and is never recorded.

## Alternatives considered

Rendering every historic avatar in WebGL would consume contexts and graphics memory. The small static instances keep the vector renderer.

## Consequences

Two stages can render concurrently. The SVG remains available on devices without WebGL 2. No inference or network call is needed for the new animations.
