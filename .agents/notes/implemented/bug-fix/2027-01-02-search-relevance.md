# Agent Note: Public search relevance

Status: implemented

English | [中文](2027-01-02-search-relevance.zh.md)

## Problem
Weak results resurfaced after fallback exhaustion.

## Decision
Rank by subject and year. Enable Wikipedia and use dated Google News RSS for news discovery.

## Alternatives considered
Increasing result counts alone retained unrelated pages.

## Consequences
Multiword searches can return no evidence. News queries may reach Google. Discovery does not verify claims.
