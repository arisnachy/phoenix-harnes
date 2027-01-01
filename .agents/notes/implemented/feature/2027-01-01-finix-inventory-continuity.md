# Agent Note: resident inventory continuity and bounded observations

Status: implemented

English | [中文](2027-01-01-finix-inventory-continuity.zh.md)

## Problem

During a real monitored restart, the resident captured 253 tools and 406 capabilities between two observations of 802 tools and 955 capabilities. It reported an ordinary observation because there were no declared broken capabilities. A temporary bootstrap reduction is not a failure, but a persistent inventory reduction is worth investigating. The persisted observation reader also returned arbitrary extra historical properties and accepted future or invalid completion times.

## Decision

Compare the current resident inventory with the last recent valid observation. A reduction of at least 16 entries and 25 percent in either count is provisional at first. Carry the bounded baseline into the next observation, discard the candidate silently on recovery, and request review only when the material change survives a second valid observation. Report exact before and after counts, not a claimed loss or automatic repair. Deduplicate by the persistent start of each reduction episode so small fluctuations do not trigger repeat notices, while a new episode after recovery is distinct. Preserve existing resource, recent failure and capability priorities. The public projection reconstructs only the declared aggregate fields and validated optional inventory or improvement metadata; impossible, future or expired timestamps cannot provide current evidence. The task history RPC also filters resident summaries and errors, and the shared browser presentation renders counts, timestamps, provisional or sustained state and next action instead of raw JSON. A material inventory notice has the same episode identity in Finix chat, and ordinary task history cannot inject a fake resident card.

## Alternatives considered

Counting every startup drop as a failure would alarm the user during normal boot. Silently assuming any non-broken registry was complete would miss a sustained reduction. Automatically restoring a count would confuse intentional configuration changes with failures and might expand access.

## Consequences

The system can demonstrate recovery after a partial observation and request a bounded inventory audit if the reduction persists. No permission changes, model calls, new task, installation, registry mutation or production repair are authorized. Legacy observations without the optional inventory remain readable, and the existing notice feed receives a stable revision.

## Testing

The real recorded count sequence is reproduced as a synthetic atlas: 802/955, 253/406, and recovery to 802/955. A second 253/406 observation produces a specific review, not an error claim; repeated and fluctuating observations in one episode remain quiet, a new episode after recovery gets a new revision, and small changes or expired baselines do not alert. Concurrent startup is also checked against the existing one-resident invariant and cancelled work is not revived. Tests also reject future and invalid timestamps and verify that unknown historical fields never cross the public projection or task RPC. Client tests cover the resident card, history, stable inventory notice, and rejection of fake resident data. Chromium checks the actual card on desktop and a mobile-width web viewport.
