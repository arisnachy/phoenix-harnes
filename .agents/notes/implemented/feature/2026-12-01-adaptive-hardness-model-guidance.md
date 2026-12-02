# Agent Note: Adaptive HARDNESS model guidance

Status: implemented

English | [中文](2026-12-01-adaptive-hardness-model-guidance.zh.md)

## Problem

Small local models have limited input space, and a model can produce usable text without supporting the structured worker response. A single proposed prompt also leaves no way to compare two deliberate strategies within one held-out experiment.

## Decision

Adapt guidance to the effective route in the assembled request and keep Phoenix Local workers on the selected model. Preserve structured results on external routes. Extend the existing cognitive tool to slice supplied evidence by UTF-8 bytes and evaluate two explicitly requested prompt strategies against one shared baseline. Keep reference answers in the evaluator.

## Alternatives considered

A new orchestrator and a second memory store would duplicate route selection and session learning. Always exploring two branches would spend inference on simple turns. Always requiring the structured worker result would exclude local models that can produce the requested text.

## Consequences

A local model can assist its own evidence analysis or prompt evaluation through fresh sequential calls. The caller gets a reproducible comparison over the cases it supplies and decides whether to adopt a candidate. The [cognitive execution guide](../../../../docs/phoenix-cognitive-execution.md) documents the bounds.
