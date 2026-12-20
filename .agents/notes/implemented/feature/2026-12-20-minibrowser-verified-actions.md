# Agent Note: Verified MiniBrowser form actions

Status: implemented

English | [中文](2026-12-20-minibrowser-verified-actions.zh.md)

## Problem

Simple form writes and verification each cost a browser round trip, and the chat viewer does not indicate where the last tool action landed.

## Decision

The MiniBrowser batches writes and verification for simple single-phase forms without submission. It re-reads controls after the browser has had time to process the changes. Multi-phase workflows and submissions retain separate verification and receipt checks.

The chat viewer shows a pointer only for an action reported by the browser on the same conversation, tab, and URL. It associates the position with a captured frame rather than moving the physical mouse. No field values are stored for this indicator.

## Alternatives considered

**Separate browser calls.** Keep them for complex or submitting flows, not for simple forms where the same evaluation can verify the resulting values.

## Consequences

The simple path saves a browser call while still detecting a changed or reverted field. Pointer feedback is transient and does not reproduce mouse motion between actions.

## Verification

Test that a reactive field reverting after a write fails verification, and that a submitted form retains its receipt checks. Test that the pointer follows the captured image and is hidden when the viewer is inactive.
