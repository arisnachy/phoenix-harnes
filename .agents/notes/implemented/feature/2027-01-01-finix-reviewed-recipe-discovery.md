# Agent Note: discover the safe usage of reviewed procedures

Status: implemented

English | [中文](2027-01-01-finix-reviewed-recipe-discovery.zh.md)

## Problem

A local model could discover saved procedures by exact id but still guess the correct operation or input serialization. The catalog deliberately avoids exposing fixture values. It needs a way to explain how to reuse a reviewed numeric or string-table procedure without widening its scope or authority.

## Decision

Add the read-only describe operation to phoenix_recipe. It accepts exactly an id and its kind from the existing catalog, revalidates the digest and bounded reviewed definition in the calling root conversation or its authorized project, and returns input/output names, supplied fixture count, operation names and the applicable run operation and input shape. It never returns fixture values, numeric constants or expressions, table filter literals, or new permission. Wrong kind, missing, tampered, extra fields, foreign scope and child requests reject. The existing save approval, run validation and list contract stay intact. The model guidance directs a model to describe an exact approved procedure if uncertain rather than recreate it.

## Alternatives considered

Returning the raw definition would expose data unnecessarily. Requiring another approval merely to retrieve safe metadata would make reuse needlessly slow. Creating another tool registry would duplicate the existing memory boundary.

## Consequences

The same pure recipe can be discovered and reused by any tool-capable model with less guessing, but metadata is not external validation, execution permission or a claim of model-level gains. The behavior stays local and bounded.

## Testing

The registered tool test first fails because describe is unavailable. It then verifies the exact table description, wrong kind, other scope, child, extra fields and tampering. Numeric tests confirm topological operation names, scope and no extra review; output has no literal values. The full Living suite and native QA workflow tests validate the existing save/run behavior.
