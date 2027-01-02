# Agent Note: Read public search passages

Status: implemented

English | [中文](2027-01-02-search-passages.zh.md)

## Problem

Discovery snippets missed facts. MediaWiki edit settings triggered false reader challenges.

## Decision

Read up to two HTTPS leads in parallel via scoped nested web_fetch calls within a shared 2.4 second ceiling.
Keep the challenge checks while excluding two edit configuration fields.

## Alternatives considered

An unrestricted HTTP reader would duplicate host policy and bypass tool controls.

## Consequences

Page hosts can receive requests. Unavailable pages remain unverified leads. An excerpt cannot prove a claim.

For common factual attributes require topical vocabulary beyond the named entity, allowing synonyms.

When no passage is available, suggest one public browser lookup only if scoped navigation and inspection exist.
