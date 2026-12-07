# Agent Note: Resume local context from encrypted page checkpoints

Status: implemented

English | [中文](2026-12-07-local-virtual-ram-checkpoints.zh.md)

## Problem

Long local document analysis can lose validated work when host memory falls below its reserve or a client disconnects. Retaining every page result also grows the working set independently of the model window.

## Decision

The document executor plans one range at a time and checkpoints only after its evidence and bounded aggregate are valid. A client-held capability encrypts each page and checkpoint. One SQLite transaction commits the original range and next checkpoint. Resume authenticates source identity, model configuration, and committed ranges before processing the next page.

The Host watches available physical memory during inference for explicit document analysis. Pressure interrupts the active pass and releases the local inference lease. Readmission waits for 512 MiB above the stop threshold to avoid retries during fluctuations around the reserve. Only the interrupted pass is retried. A job shares one bounded recovery budget.

## Alternatives considered

Keeping all validated evidence in memory ties working memory to document length. Treating every interrupted request as complete risks silent loss of coverage. Restoring evidence with only a filename or model tag makes mismatches hard to detect.

## Consequences

The JSON request decodes the original text once. With a checkpoint key, the Host stages it in encrypted chunks and releases the decoded source before inference. After restart the client identifies the source by its hash. The Windows observer reports paging, commit and process measurements separately.
