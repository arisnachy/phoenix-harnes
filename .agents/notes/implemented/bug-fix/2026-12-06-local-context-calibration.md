# Agent Note: Persist and apply measured Ollama context

Status: implemented

English | [中文](2026-12-06-local-context-calibration.zh.md)

## Problem

Phoenix can report the model's architectural limit while using a small cold-start context for an entire conversation. An estimate based on the model weights cannot recover the memory already paid by a resident model or establish whether the engine can answer at a given allocation.

## Decision

The Host calibrates linked Ollama models in idle scans and lets a user rerun calibration from Settings. Allocation samples require both a completed generation and a residency observation. The profile key includes the exact model digest, Ollama version, and Windows hardware inventory. The selected model prefers the largest usable sample under current memory, and the local route can request a larger verified allocation for a turn. The synthetic functional workload has its own result because short inference confirms allocation only.

When the cold estimate cannot admit a larger step, the Host may verify a small bootstrap with physical RAM reserved for the model and the system. It checks the reserve while loading and retains previously measured windows if a larger step fails. A chat request can interrupt an idle benchmark before taking the inference lease. The chat picker loads the selected model's reasoning choices independently of the benchmark. Cloud routes fit against the selected provider capacity and can omit complete historical exchanges from the outgoing request. The newest human turn, system messages, and incomplete tool transactions stay available.

When the architecture limit is absent from Ollama metadata, the initial operational estimate cannot serve as a recovery ceiling. The adapter delegates the intact request without a fixed 64K fallback, and the Host treats the requested allocation solely as a resource-planning bound. A successful allocation requires live residency for the exact model, and the native limit remains unknown. A detected architecture limit, explicit user cap, or physical memory denial remains authoritative.

## Alternatives considered

Keeping only the latest context estimate loses evidence when available memory changes. A fixed context floor can reject a fitting request or reserve more memory than a small turn needs.

## Consequences

A completed calibration survives restart. A temporary shortage can reduce use of a profile without losing its measurements. A calibration defers when another model is resident. The synthetic benchmark measures its supplied input and does not establish full-length recall at the highest observed allocation.
