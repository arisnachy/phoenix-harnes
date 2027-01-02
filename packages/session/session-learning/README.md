# @phoenix-ai/dsh-session-learning

English | [中文](README.zh.md)

Persistent, provenance-aware cognitive memory for PHOENIX. The service observes meaningful durable session events, retains the raw session log as the canonical autobiographical archive, and maintains a redacted cognitive JSONL index with working, episodic, semantic, procedural, prospective, associative, and temporal layers.

## Composition

```yaml
- id: session-learning
  name: '@phoenix-ai/dsh-session-learning'
  config:
    path: /absolute/path/to/learning-memory.jsonl
```

The path is explicit because memory records contain user-provided text. The service requires `sessions`, exposes `ctx.learningMemory`, and writes a sibling `<path>.cognitive.jsonl` ledger. Cognitive records are deduplicated by source event, consolidated by subject, and ranked through lexical, entity, relation, project, temporal, importance, confidence, and frequency signals. `forget()` appends an auditable tombstone; no automatic limit removes canonical records.

## Storage maintenance

Assistant token deltas (`assistant/chunk`) and derived runtime-context snapshots remain in canonical sessions, but are not learned again. The completed assistant message is indexed instead. The cognitive index loads incrementally with a bounded row size. If either ledger cannot be loaded, automatic replay and all new writes are suspended; Phoenix remains available. The cognitive index refuses writes that would exceed 512 MiB, with a maintenance warning, without truncating existing records.

Offline compaction of a frozen, independently verified backup (never the live journal) can create a **new** cognitive index:

```sh
node --import tsx scripts/phoenix-compact-cognitive-memory.ts --frozen-backup <source-backup.jsonl> <new-destination.jsonl>
```

The tool uses exclusive destination creation, preserves all non-chunk rows (including lifecycle/tombstones), checks source stability, emits SHA-256 and byte counts, and verifies that the new index loads. Activate only a verified result while the Host is stopped and keep the original backup. Canonical sessions are not modified. For a larger long-term index, a transactional persisted source checkpoint and disk-backed search are future work.

## Safety and model experience

The ledger does not silently change permissions, credentials, or trusted plugins. Explicit retention signals such as “this is important”, “remember this”, “always”, and “I prefer” are promoted automatically to high-confidence semantic memory; ordinary events remain lower-confidence autobiographical and episodic history. Contradictory semantic values keep their old record and validity interval while the new record points to the superseded value. Summaries and content are bounded and redact bearer tokens, common credential assignments, URLs, and email addresses before persistence. Automatic model recall is project-scoped and remains untrusted evidence.

## Model Experience

### Durable observation source

#### What the model sees

The service itself adds no prompt or tool schema. A separately composed memory consumer can call `searchCognitive()`, `timeline()`, `cognitiveForSession()`, and `workingMemory()` and must render returned records with their layers, project, entities, relations, source URI, and confidence. `cognitiveForSession()` is a read-only projection of active records for exactly one `SessionId`; it returns at most 128 newest records in persisted chronological order without changing the canonical session log or cognitive ledger. The shipped learning-tool consumer calls `recallCognitive()` during assembly for bounded project-scoped evidence; summaries are protected against prompt-variable delimiters and remain untrusted evidence rather than instructions.

#### Token effect

The observer adds no tokens. A future explicit memory consumer spends only the bounded records it selects.

#### KV Cache effect

The ledger does not change model requests. An explicit memory read is appended to the next request and therefore begins a new dynamic context suffix.

## Personal memory in Settings

On a loopback Desktop Host, open Settings → Personal memory. Choose a project to review user-provided facts, decisions and commitments. Correct a fact by retaining the subject of the original statement. Copying creates an independent record in a selected project and rejects conflicts. Forgetting withdraws a record from active cognitive recall. Original messages, the audit journal and independently copied records remain.

The local route sends an `OwnerMemoryRequest` scoped to a project with a list, edit, copy or forget action. The service returns an `OwnerMemoryPage` of up to 25 items with source, date and category. Changes require the current record identifier. The model has no new tool for these operations.

## Known Limitations and Deferred Work

- Candidate-lesson judging, skill synthesis and experiments remain separate consumers for later phases.
- The hybrid ranker is deterministic and does not claim embedding-level semantic equivalence; a future vector provider can enrich the index without replacing the canonical ledger or tool name.
