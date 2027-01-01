# @phoenix-ai/dsh-tool-ask-user

English | [中文](README.zh.md)

Model-facing `ask_user_question` tool over `ctx.userQuestions`. It lets the model ask the human a concise question when it needs confirmation, a choice, or missing information before continuing.

## Tool

`ask_user_question` accepts:

- `questions` — required non-empty array of question objects.
- `id` — required stable id on each question, echoed in the answer.
- `question` — required question text for each question.
- `header` — optional short heading.
- `detail` — optional decision-relevant context in Markdown (up to 2000 characters). The generic question renderer does not load model-provided remote images.
- `options` — optional choices with `label` and `description`. If recommending a choice, put it first and set `recommended: true`; keep labels in the conversation language.
- `visual` on an option: a native `palette` of 2-5 literal `#RRGGBB` colors, a `comparison` of 1-4 factual label/value pairs, or an `image` with the opaque `attachmentId` of a visible authorized raster in the current session. Use native `read_image(for_question: true)` to obtain that ID from a successful read. Up to six image options, each PNG/JPEG/WebP, 2 MiB and 2048 px per edge. An optional caption explains the visual. Only the original option label is submitted; no URLs, file paths, or remote resources are accepted.
- `multi_select` — whether that question may return more than one selected option.

The tool calls `ctx.userQuestions.ask()` and returns canonical `{ answers: [{ id, selected, custom? }], automatic? }`. `selected` contains option labels; `custom` carries a free-form answer, supplementing `selected` for a multi-select question and overriding it for a single-select question. `automatic: true` is present only when the deadline selected the recommendation; it resolves the current decision and never signals mission completion. The Native renderer preserves the compact JSON text shape `{ "answers": [{ "id": "...", "selected": ["..."], "custom": "..." }], "automatic": true }` when applicable.

## Role

This is the Consumer package for the user-questions seam. It does not render UI and does not know how input is collected; it only translates model arguments into `AskUserQuestionRequest` and returns the human answer to the agent loop.

## Model Experience

### Tool schema

#### What the model sees

The model sees the generated [`ask_user_question` schema](../../../docs/tool-catalog.md#phoenix-aidsh-tool-ask-user), including question ids, prompts, headings, context, options, and multi-select flags. The local reduced catalog keeps the admitted question tool visible; it does not add permissions to a restricted agent.

#### Token effect

Fixed schema cost on every request where the tool is visible.

#### KV Cache effect

Prefix-stable while the definition and visibility are unchanged. Plugin lifecycle or scoped restrictions may invalidate reuse from this schema.

### Tool-call history and result

#### What the model sees

The model's full questions remain in the assistant tool-call arguments. After the human answers, the next step sees compact JSON in the exact shape `{"answers":[{"id":"<id>","selected":["<label>"],"custom":"<text>"}]}`; after a deadline it additionally sees `"automatic":true`. `custom` is omitted when unused and `selected` can contain zero, one, or several labels. An automatic result is a step decision, not a completion, cancellation, or blocker; the active mission must continue. UI interaction while the call is pending is not model context.

#### Token effect

Arguments and answer JSON are data-dependent retained tokens; there is no token cost while waiting for the human.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

- **A pending question blocks the tool call until the human answers** — the tool declares no `timeout-policy` budget; cancellation rides the turn's `exec.signal` only.
- **Runtime-owned subagents cannot ask the user** — `ask_user_question` rejects a live child owned by another agent with `DELEGATED_CALLER`; the child must include the unresolved question or decision in its final result. Durable lineage does not decide this boundary, so a lineage-bearing session resumed as a runtime root may ask normally.
- **Native answers render as JSON text** — the canonical value remains structured, but the model-facing result uses compact JSON rather than a richer content-block vocabulary.


**Sensitive questions.**

Set `sensitive: true` for symptoms, clinical history, treatments, consent, identity or any question whose answer must come from a human. The existing 60-second ASK countdown remains visible; on expiry it returns `{ selected: [] }` and `automatic: true` rather than choosing a diagnosis, symptom, drug or consent. The ordinary decision flow is unchanged.

The optional `clinical_longitudinal` tool can create a pseudonymous patient ID, request explicit ASK consent before encrypted recording, and retrieve a patient-scoped dated timeline and same-unit lab deltas. It requires a separately configured local vault key; Phoenix does not silently save clinical data.

**Explicit human decisions.** Set `require_human: true` when the owner wants to choose personally. PHOENIX also recognizes an explicit wait request in the current human message. The live question has no automatic deadline; the owner can answer, skip or cancel. A recommendation does not substitute for consent. It does not yet persist pending calls across a Host restart.
