# Agent Note: bounded Finix observation length contract

Status: implemented

English | [中文](2027-01-01-finix-observation-contract.zh.md)

## Problem

An isolated real Swift run using the local Phoenix proxy and native initiative executor successfully proposed a numeric experiment, then called the pure recipe verifier with three passing synthetic fixtures and the exact experiment ID. Its structured observation was 746 characters and silently failed the 450-character material-result guard, leaving the experiment pending despite the current successful receipt. The production child transport was not exercised by this QA adapter.

## Decision

Align the model-visible proposal and review field descriptions with their enforced bounds. A review observation remains bounded, now 8–800 characters, with a concise 180–300 character target and no next proposal. Apply the same 800-character admission bound in receipt verification and transition. Preserve the original 450-character persisted experiment record for downgrade compatibility, with an explicit history marker when compacted. Keep the complete bounded verified observation in the existing durable execution summary. Invalid or stale observations never enter the exhaustion notice. The exact ID, owner revision, admitted real receipt, control-character and schema checks remain unchanged. Retain the full bounded observation and evidence limitations; never turn a missing or invalid receipt into a success, create new tasks or grant new permissions.

## Alternatives considered

Increasing the persisted record limit would break older readers. Dropping the observation would lose actual evidence; asking the model to retry without a visible bound would repeat the same failure.

## Consequences

Longer verified evidence can enter the durable history while older readers retain the compact record. The qualification still requires an exact current receipt; an observed experiment is not proof of a deployed change or a real production background child.

## Testing

The regression captures a 746-character observation with a current admitted receipt, verifies its transition to observed, compact downgrade-safe record, complete durable history and cold round trip, and rejects missing evidence, wrong ID, 801 characters and control characters. The four focused native suites and additional durable ledger test passed. Installed model/controller durability still needs separate qualification; no production initiative was created.
