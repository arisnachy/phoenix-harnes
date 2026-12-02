# Local inference recovery under transient memory pressure

English | [中文](2026-12-02-local-memory-pressure-recovery.zh.md)

The shared local admission queue holds the original request when there is not enough measured free RAM. An idle host rechecks at a bounded interval, without extending the existing request deadline or reducing its memory reserve. The queue returns the same request to the selected local engine when it has capacity, or reports memory pressure if the deadline expires. Cancellation removes its wait and timer. Invalid measurements never admit a request. Already-loaded weights are not reserved again.

This integrates the admission change and regressions reviewed in PR #2425 into the isolated local-first candidate.
