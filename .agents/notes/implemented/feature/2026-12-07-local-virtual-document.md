# Agent Note: Process complete text with the selected local model

Status: implemented

English | [中文](2026-12-07-local-virtual-document.zh.md)

## Problem

An oversized document can exceed the selected Ollama model's physical window. The local context planner has original-text ranges and a bounded evidence reducer. The Host needs a callable inference path for those ranges.

## Decision

The local document endpoint holds one shared inference lease, validates the exact model and physical admission throughout the request, and runs a single inference when the text fits. Larger inputs use the existing page executor for extraction and synthesis. Source content is data in each call, with tools unavailable to this standalone operation. The success response identifies the original text by digest and ranges and reports native token usage.

## Alternatives considered

Adapter-level overflow recovery needs durable source provenance and affects existing conversational and tool-call semantics. An independent background model would need its own lifecycle and would break selected-model fidelity.

## Consequences

The endpoint can be exercised by an explicit loopback caller. Its coverage metric describes the ranges processed and the benchmark measures exact recall separately. Client disconnection or an incomplete inference prevents a success report. The caller controls retention of the original text.
