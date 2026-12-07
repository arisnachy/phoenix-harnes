# Agent Note: Nemotron 3 Nano input context was underestimated on OpenRouter

Status: implemented

English | [中文](2026-10-22-openrouter-nemotron-context-metadata.zh.md)

## Problem
Phoenix rejected a request for `nvidia/nemotron-3-nano-30b-a3b` because the computed safe input budget was 122,880 tokens after reserving 4,096 for safety and 4,096 for output. Therefore the resolved model `contextWindow` was 131,072, while the outgoing input was estimated at 187,208 tokens.

## Decision
OpenRouter's public model page documents a 262,144 token context window for exactly this route: https://openrouter.ai/nvidia/nemotron-3-nano-30b-a3b

Restore the documented context when an inherited catalog capacity is stale on the official OpenRouter endpoint. The effective safe budget then becomes 253,952 tokens and this particular 187,208-token request is admissible.

Never increase an explicit user model context override or a private gateway whose actual capacity may be lower. Do not silence true CONTEXT_WINDOW_EXCEEDED failures; retain request-only catalog/tool fitting and the durable compaction recovery path. Model/provider upstream endpoints may enforce stricter limits than the public directory. Those remain real, recoverable context errors or blocks, not permission to fabricate success.

## Alternatives considered

Increasing a user's explicit context override or trusting a private gateway to match the public catalog was rejected because either can exceed the route's actual capacity. Suppressing context-window errors was rejected because upstream routes may enforce stricter limits.

## Consequences

The request can use the documented OpenRouter context capacity when the official route metadata is stale, while explicit overrides, private gateways, and real overflow failures retain their prior limits and recovery path.

## Verification
Catalog tests verify official-route correction, non-OpenRouter isolation, override precedence, and the example 187,208-token request. Context-fitting tests ensure the original user content remains intact when the chosen route cannot fit it.
