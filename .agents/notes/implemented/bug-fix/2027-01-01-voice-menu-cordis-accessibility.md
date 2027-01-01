# Agent Note: voice menu accessibility and settled Cordis snapshots

Status: implemented

English | [中文](2027-01-01-voice-menu-cordis-accessibility.zh.md)

## Problem

The Cordis browser replay passed the actual tool lifecycle but failed its ARIA golden. Current chat intentionally omits obsolete private-reasoning disclosures and includes the mobile-link control. The voice-options disclosure was a nameless accessibility group with a Spanish-only summary. The model selector also sometimes painted an initial placeholder, and the asynchronous activation outcome can land before or after the first turn ends.

## Decision

Localize the native voice-options group, summary and tooltip in English, Spanish and Chinese without changing the call or permission path. Keep the actual native keyboard toggle. Verify the mobile link, ended public phase label, absence of the obsolete reasoning labels and visible model identity before comparing the exact ARIA golden. Select either of two precise goldens using the durable completed-turn count; an asynchronous plugin receipt may resume the same turn or start a separate turn. Require all turns completed and exactly one Cordis outcome injection. Do not normalize away action buttons, model identity, turn counts or failures.

## Alternatives considered

A blanket golden refresh would silently accept the nameless disclosure and transient selection. Forcing or suppressing a real activation continuation would change execution behavior merely to satisfy a snapshot. The two valid completed variants are distinct and explicitly compared.

## Consequences

The voice-options control is named in the active locale and retains native keyboard operation. Actual public progress and tool receipts remain intact, without rendering private reasoning or changing any permission. The tests check the settled model name and valid asynchronous delivery instead of relying on one timing race.

## Testing

Three new locale tests first fail, then 102 InputBar and ReasoningRow tests pass. A local, keyless replay with installed headless Chrome reproduces the original 4/5 result; the native plugin lifecycle works, only the golden mismatches. The updated replay verifies Enter opens and closes the voice disclosure and all five cases pass. The separate three-turn golden is derived exactly from the observed browser diff: one extra completed-turn footer and the count of three rather than two; no other change. Two final browser replays pass 5/5 each (two completed turns in both; the three-turn variant was observed separately). The recorded model fixture is unchanged and no real provider or production session is used.
