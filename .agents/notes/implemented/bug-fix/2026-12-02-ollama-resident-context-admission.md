# Ollama resident context admission

Status: implemented

## Problem

A resident Qwen3.5 model reported a native window of 262,144 tokens and a 4,096-token allocation. The cold-load estimate budgeted the weights again against free RAM, and the budget for a turn with tools could fail before the Host refreshed the catalog or requested a larger allocation.

## Decision

The Host refreshes capacity for the selected Ollama tag ahead of adapter fitting with bounded loopback requests. It can reuse a measured allocation with little free RAM and keeps the shorter residency interval under memory pressure. With known KV geometry, growth budgets only additional cache against physical RAM after reserving system headroom. Cold load still uses the cold estimate. The model's native context limits both plans, and the proxy requests the capacity needed by the complete turn in 4,096-token increments.

## Verification

Resource plan tests exercise growth from 4,096 tokens, reuse under pressure, native bounds, and missing residency or cache geometry. The proxy metadata test verifies that the refreshed capacity reaches the adapter without starting the backend.
