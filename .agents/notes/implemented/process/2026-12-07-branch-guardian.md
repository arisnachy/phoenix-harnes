# Agent Note: Enforce MAIN and STABLE tree parity

Status: implemented

English | [中文](2026-12-07-branch-guardian.zh.md)

## Problem

Independent feature merges into MAIN and STABLE produced duplicate histories and different runtime content. Equal pull request counts cannot establish release parity.

## Decision

MAIN is the integration source. Promote its reviewed content to STABLE through pull requests; do not independently patch STABLE. Reconcile any exclusive changes into a shared candidate before promotion. Compare Git tree IDs rather than commit counts. The Branch Guardian audits pushes and scheduled runs; the existing main guard checks the actual STABLE candidate tree before building a promotion or publishing a STABLE push. A mismatch fails closed. All existing review, CI and publication controls remain in place.

## Alternatives considered

Force pushes, independent cherry-picks and disabling failing checks can hide lost changes or divergent behavior. An atomic two-branch merge is not provided by ordinary pull request APIs. The guardian therefore detects temporary drift without rewriting protected refs.

## Consequences

A MAIN merge can temporarily precede STABLE while its promotion awaits CI. Review the guardian failure and use a promotion pull request; do not bypass it. Both trees may match while commit IDs differ. Require the existing main guard in branch protection for STABLE. The guardian itself is read-only, and never grants merge permission.
