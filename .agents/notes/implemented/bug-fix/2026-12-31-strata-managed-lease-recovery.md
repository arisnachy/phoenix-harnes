# Agent Note: recover a replaced Strata managed lease

Status: implemented

English | [中文](2026-12-31-strata-managed-lease-recovery.zh.md)

## Problem

An always-on PHOENIX Host resumed after an update. The official Strata controller had restarted the selected model in the previously reserved port under a new process identity. The model was healthy, but the old ownership receipt no longer matched. The Host correctly refused an unverified owner and user turns failed before inference with HTTP 503.

## Decision

The always-on runtime may reconcile only its last managed port when the exact selected model and context agree, the old process has positively exited, the official tracked record and live Windows listener independently identify the replacement, and both controller and native status confirm idle with no queued requests. The actual installed profile, official control, and health must agree. Recheck identity immediately before one official graceful stop; no forced termination, foreign port claims, receipt forgery, or provider change. A fresh ordinary start requalifies the profile, and only a confirmed running result clears the stale error. On-demand and unknown/occupied instances retain the refusal.

## Alternatives considered

Reusing the replacement solely by matching its port would mistake an external process for a managed owner. Force-stopping a conflicting model would interrupt active or queued requests. Keeping the previous refusal for every replacement preserved safety but left the selected always-on runtime unavailable indefinitely. The verified, bounded handoff preserves that refusal for other instances and performs an ordinary qualified start only after the exact idle lease has been released.


## Consequences

The recovery happens at the model admission boundary, before output or tool effects, without replaying a previous turn. Any ambiguous stop or changed profile halts admission; a subsequent normal request may try again. Real manual recovery on the affected host restored the selected model and completed a user mobile turn; automated replacement behavior is covered by synthetic controller and identity fixtures, and the healthy real instance was verified as untouched by the candidate. The latter does not claim a second live replacement was induced.
