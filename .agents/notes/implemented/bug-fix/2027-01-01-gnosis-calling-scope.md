# Agent Note: GNOSIS resolves the calling agent's registry

Status: implemented

English | [中文](2027-01-01-gnosis-calling-scope.zh.md)

## Problem

GNOSIS promised to search the visible registry, but its tool registration called the global schema view, omitting agent-owned tools and potentially returning names outside the calling agent's restricted scope. A denied or unavailable tool could look like a valid candidate; a valid scoped tool could be missed.

## Decision

Pass the actual ToolRunContext into the schema provider and obtain schemas for exec.agent when building the graph. Apply that same scoped view to search, check, trace, context, conflicts and inspect. The existing evidence/dependency filtering and runtime execution policy are unchanged. Calls without an agent retain their existing global diagnostic view. No new grants, execution, I/O or automatic repair.

## Alternatives considered

Filtering global results after ranking would still miss scoped registrations and could leak dependency information. The existing registry already implements the required scoped view, so a separate allowlist would duplicate policy.

## Consequences

Discovery reports only tools currently visible to the calling agent, includes its own registered capabilities and preserves the distinction between registration and execution or permission. Global diagnostic calls retain their intended semantics. A hidden dependency remains unresolved without revealing its identifier.

## Testing

A test reproduced the wrong global result: private_global was returned instead of local_only. After the fix exactly the scoped tools are shown, another scope sees only the shared tool, and search/check/trace never return the hidden identifier. A registered Host integration test mounts the actual adapter and restricted agent registry; it returns the local fixture and GNOSIS, not the global fixture. Existing GNOSIS, adapter and registry scope tests passed (46 tests over four suites). Host type checking passed.
