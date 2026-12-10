# Agent Note: Private local performance diagnostics

Status: implemented

## Problem

A resident model is not evidence of a resident cognitive cache. Desktop response delays, repeated prefill, and timeouts need measurements that distinguish Host preparation from engine work without disclosing conversations or polluting the composer.

## Decision

The existing bounded, opt-out Host telemetry collector receives local request timings, outcome codes, and common-prefix character counts for system instructions, serialized schemas, and history. Prefix observations are session-scoped and retain hashes in memory, not prompt text. Completed native Ollama streams contribute a separate timeline of engine-reported counters. Hardware settings exposes recent observations and explicit JSON and CSV downloads of allow-listed diagnostic data. No conversation content, raw tool arguments, credentials, or full error messages are exported.

## Alternatives considered

**Composer indicators.** Rejected because the measurements are diagnostic evidence, not controls required for everyday conversation.

**Infer a one-to-one correlation from native timestamps.** Rejected because concurrent requests and internal retries can make such joins misleading.

**Log complete request payloads for replay.** Rejected because they can contain private profile, history, and tool data.

## Consequences

The collector retains at most 600 native observations and the existing bounded request history. Disabled collection stops new observations. A missing native counter is not zero; agent input tokens exclude cached tokens while native totals include them. The diagnostic export records available evidence and does not certify speed, persistent KV restoration, or cognitive prewarming. The observations are not a new inference call.
