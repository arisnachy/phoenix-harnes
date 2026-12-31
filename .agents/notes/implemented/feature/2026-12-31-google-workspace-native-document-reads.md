# Agent Note: dedicated read-only Google Workspace document tools

Status: implemented

English | [中文](2026-12-31-google-workspace-native-document-reads.zh.md)

## Problem

Google Docs, Sheets, and Slides were reachable through the bounded generic Workspace request tool. Using a generic relative path required every model to know the correct resource, query, field mask, and response structure, and made public navigation or oversized raw responses more likely.

## Decision

The Google Workspace plugin adds five dedicated GET-only tools: Docs text/tab metadata, Sheets metadata and an explicitly qualified A1 rectangle, and Slides metadata and single-page text. The Host OAuth broker remains the only network boundary and owns the service roots and grants. Inputs accept bare IDs or narrowly recognized canonical sharing URLs; paths and masks are constructed by the application. Each projection checks response identity or exact A1 scope, rejects oversized raw JSON, and labels literal content untrusted. Tab, row, cell, group, and text budgets produce explicit partial results or a safe refusal rather than silent raw truncation. The personal-tool selector gives these authenticated readers precedence over public navigation for explicit Google document requests; scoped tool restrictions still govern execution.

## Alternatives considered

**Rely on the generic request tool alone.** It preserves broker authority but pushes API-specific reasoning and response interpretation onto every model, increasing errors. Dedicated schemas constrain the common read operations while leaving uncommon requests available through existing protections.

**Use public browsing for canonical document sharing links.** This may expose links and fail on private documents. Reading through the authorized broker avoids public navigation for explicit connected document requests.

**Expand authorization or automatically write documents.** Reading does not require a new grant or any mutation. Existing approval and authorization gates remain unchanged; dedicated writing is separate work.

## Consequences

The tools return bounded actual text and tables, typed spreadsheet values or formula text, and ordered slide IDs, not a visual or formula-execution guarantee. Notes and image URLs are excluded from slide projections. Synthetic broker and real tool-registry tests cover exact paths, metadata-only access, invalid IDs and ranges, denied calls, typed values, nested content, and output limits. No private account content is read during qualification.
