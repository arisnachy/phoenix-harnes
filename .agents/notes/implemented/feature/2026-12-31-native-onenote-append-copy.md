# Agent Note: append a page to a verified OneNote section copy

Status: implemented

English | [中文](2026-12-31-native-onenote-append-copy.zh.md)

## Problem

The native OneNote tool could create a new section but could not add a page to the user's existing attached section. A direct edit would risk altering the original notebook, and the larger worker exposed Windows' command-line length limit.

## Decision

`phoenix_onenote_append_copy` operates on exactly one current user-attached .one section. The Host verifies the attachment identity, byte budget, signature and SHA-256, and passes an isolated copy to the installed local OneNote COM backend. The worker opens only its private notebook and verifies the section's path, parent and page identities. It limits the source to supported text pages, prohibits DTD and external/active markup, checks old text and page order, appends exactly one literal text page, and independently verifies new text and the final digest. Original and delivered attachment identities must differ. The current attachment is never overwritten.

A short fixed bootstrap reads the app-owned worker from a private temporary file, hashes the exact bounded bytes before executing them, and receives the note contents only through JSON stdin. This avoids Windows' command-line length limit without accepting caller-supplied script paths or interpolating note contents into executable code. The lazy router offers the append tool for explicit attached-section page requests and retains the existing new-note route.

## Alternatives considered

**Edit the source in place.** This would change the user's original section, complicate rollback, and permit an unintended open notebook. The verified private copy preserves the source.

**Use an arbitrary script or export a text substitute.** A generic script grants unnecessary authority and a text substitute loses the editable OneNote section. The bounded native backend returns actual .one bytes.

**Continue embedding the entire worker in a command-line argument.** The real Windows process failed at the argument-size boundary. A small digest-pinned launcher avoids this limit while still keeping executable content application-owned.

## Consequences

The initial append scope supports verified text pages and refuses unsupported embedded or active content rather than silently flattening it. The proof covers preserved text, page order and file identities, not visual fidelity or arbitrary notebook synchronization. A real installed OneNote COM integration test created a synthetic section, added a page through the actual tool registry and verified the separate two-page attachment. A separate native sample also verified unchanged original bytes and the distinct output. Portable tests exercise missing/ambiguous attachments, malformed signatures, receipt mismatches, and preservation of the original. No private user sections were used in qualification.
