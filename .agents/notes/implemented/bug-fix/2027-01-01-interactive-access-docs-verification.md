# Agent Note: Interactive full access and effective Google Docs typography

Status: implemented

English | [中文](2027-01-01-interactive-access-docs-verification.zh.md)

## Problem

A private user-approved Docs report in Web/Desktop was rejected before execution because the full-access preset set `approval/policy: never`. After the exact operation was approved interactively, the document was created and visually correct, but its readback falsely reported an uncertain composition. The independent native response omitted redundant 11 pt character formatting; the same revision's NORMAL_TEXT named style explicitly supplied 11 pt.

## Decision

The Web bundle keeps unconfined local file access independent from interactive authorization. High-risk reviewed operations still require a human answer; explicit never and headless settings remain fail-closed. Persisted policy overrides are not silently reinterpreted. The localized confirmation describes this boundary.

The styled-document verifier requests the exact tab's namedStyles alongside body content, resolves effective typography from inline, paragraph named style, then NORMAL_TEXT, and rejects malformed or missing evidence. Exact content, revision, tab identity, one-time authorization and private ownership checks remain. No additional write is attempted on an uncertain outcome.

## Verification

Regression tests reproduce the deterministic rejection and provider omission before the fixes. Synthetic approval tests cover an affirmative response, refusal, high-risk timeout and headless/explicit never. The corrected verifier passed the actual provider-normalized response of the fictional report with anonymized IDs, while an altered inherited font failed. No second external document was created. Browser-layout review remains separate from API verification.

Android review of the same report showed the first line of the callout crossing its accent border. All four themes now set matching first-line and continuation indents (18 pt), right inset (10 pt) and border padding (6 pt), with native readback checking the geometry. With explicit approval, the exact existing report was changed only in the callout paragraph; independent readback confirmed identical text and other paragraphs and verified the new insets. Physical mobile visual confirmation is separate and pending.

## Alternatives considered

**Silently allow every request in full access.** Rejected because filesystem access is not authorization to carry out a reviewed external operation. Explicit unattended rejection is also preserved rather than repurposed.

**Assume missing font fields always mean 11 pt, or recreate a document after an uncertain result.** Rejected because both could hide incorrect output; a second creation could make a duplicate. The verifier resolves effective native style from the exact revision, and uncertain writes are not retried.

**Change only the accent stripe or its padding.** Rejected because the physical Android capture showed the first line displaced independently of its continuation lines. Matching both indents addresses the difference directly.

## Consequences

Full local file access remains available; operations that require review remain answerable instead of being silently rejected by the interactive preset. A legacy explicit never override is not changed automatically. Native editorial output can prove exact content, effective typography and callout geometry without certifying physical layout. The four themes use slightly more inset space and require no duplicate document creation.
