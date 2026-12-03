# Agent Note: Ollama resident context admission

Status: implemented

English | [中文](2026-12-02-ollama-resident-context-admission.zh.md)

## Problem

A resident Qwen3.5 model reported a native window of 262,144 tokens and a 4,096-token allocation. The cold-load estimate budgeted the weights again against free RAM, and the budget for a turn with tools could fail before the Host refreshed the catalog or requested a larger allocation.

## Decision

The Host refreshes capacity for the selected Ollama tag ahead of adapter fitting with bounded loopback requests. It can reuse a measured allocation with little free RAM and keeps the shorter residency interval under memory pressure. With known KV geometry, growth budgets only additional cache against physical RAM after reserving system headroom. Cold load still uses the cold estimate. The model's native context limits both plans, and the proxy requests the capacity needed by the complete turn in 4,096-token increments.

## Alternatives considered

Charging resident model weights against free RAM on every turn was rejected because the weights are already allocated. Rejecting a larger tool turn before refreshing the selected model's resident capacity was rejected because the old catalog could be stale; cold-load estimation remains in place for models that are not resident.

## Consequences

Resident allocations can be reused and grown within measured KV-cache and system-memory limits, while cold loads and unknown geometry keep conservative estimates. The Host does not start the backend merely to refresh proxy metadata.

## Verification

Resource plan tests exercise growth from 4,096 tokens, reuse under pressure, native bounds, and missing residency or cache geometry. The proxy metadata test verifies that the refreshed capacity reaches the adapter without starting the backend.
