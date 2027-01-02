# Agent Note: Mobile search reports and dated articles

Status: implemented

English | [中文](2027-01-02-mobile-search-canvas.zh.md)

## Problem

The mobile Markdown code path displayed canvas JSON.
Generic headlines matched a publisher name. Large HTML headers exhausted the body prefix before article text.

## Decision

Render a bounded read-only canvas subset with native views.
Use dated direct article feeds for generic headlines, prioritize demographic references and read past HTML headers.
Retain the response byte ceiling and all public network restrictions.

## Alternatives considered

Running generated scripts on the phone or accepting a homepage as evidence would weaken the trust boundary.

## Consequences

Unsupported blocks remain literal. Headline dates follow the Host calendar. Evidence still requires source verification.
