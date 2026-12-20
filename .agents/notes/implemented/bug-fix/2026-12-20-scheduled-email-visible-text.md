# Agent Note: Visible text in scheduled email

Status: implemented

English | [中文](2026-12-20-scheduled-email-visible-text.zh.md)

## Problem

Host-delivered scheduled mail uses an execution summary that can serialize internal reasoning alongside the intended message.

## Decision

The host mail path selects only text blocks before bounding and delivering the body. A result without visible text sends no email. Non-mail execution summaries retain their existing format.

## Alternatives considered

**Instruct the model to omit reasoning.** The provider can still deliver reasoning in a separate block; a prompt cannot enforce the transport boundary.

## Consequences

Reasoning and other non-text blocks stay out of the email body. The scheduled mail regression uses an in-memory sender to verify mixed output and output without visible text.
