# @phoenix-ai/dsh-tool-google-workspace

English | [中文](README.zh.md)

Model-facing Gmail, Google Calendar, Google Drive, and bounded advanced Google Workspace tools over the Host-owned `ctx.googleApi` broker. This package never receives an OAuth access token, refresh token, authorization code, PKCE verifier, or arbitrary destination URL: the Host broker fixes each Google API root and required scope and injects the Bearer token only at the final network boundary.

The dedicated tools cover Gmail search/read/send, Calendar event listing/creation, Drive and Contacts search, and bounded Docs, Sheets, and Slides reads, plus explicit private-copy Docs text append and new private styled Docs creation. `google_workspace_request` is the escape hatch for Workspace operations not yet represented by a dedicated tool; it still accepts only one enumerated Google service and a relative path under that service.

A reviewed google_calendar_create_event also requests a private local Phoenix reminder 30 minutes before the confirmed event by default (reminder_minutes, integer 0–10080; remind_in_phoenix=false opts out). The native linked path pins the same account and calendar for the write and returns a separate phoenixReminder receipt. A confirmed appointment is never duplicated when the local notice cannot be scheduled. At delivery the Host revalidates the exact event using the same account, reschedules a moved appointment, suppresses a cancelled/unverified event, and does not wake the LLM. Existing Google alerts are not modified. A non-native connector may create the reviewed appointment but reports the local linked reminder as unavailable.

## Dedicated document reads

- `google_docs_read` accepts an exact document ID or canonical sharing URL and returns bounded tab text and tables. Metadata-only mode lists tab identities without body content. Partial projections are explicit.
- `google_sheets_metadata` lists sheet IDs, titles and grid dimensions without reading cells. `google_sheets_read_range` requires an explicit sheet-qualified bounded A1 rectangle and retains literal typed values or formula text; it never evaluates formulas.
- `google_slides_metadata` lists ordered page IDs. `google_slides_read_page` reads bounded visible shape and table text from one exact page, excluding notes and image URLs. It does not certify visual fidelity.

These tools use fixed service paths and field masks, make only GET requests through the existing broker, and do not add OAuth scopes. Text and cells are untrusted data. A denied grant, malformed response, incorrect identity, or oversized raw response fails closed.

## Explicit private-copy Docs edits

- `google_docs_copy_append` requires the exact source document ID, a new private copy title, an existing tab ID, and the literal text to append. A complete user approval precedes the transaction.
- It requires the existing native Drive and Docs OAuth permissions on a single pinned grant. There is no automatic CLI/account fallback, sharing, mutation of the original, or replay of an ambiguous write.
- It verifies the account-owned root, owner-only permissions, source and copy text, exact revision-locked insertion, independent readback, and copy privacy after the write. Unsupported structures or uncertain outcomes fail closed. It does not certify visual formatting fidelity. More complex Docs, Sheets and Slides edits remain separate work.

## Create private styled Google Docs

- `google_docs_create_styled` creates a new editable native document in the account-owned My Drive root, with executive, editorial, scientific or creative type and color palettes.
- The model supplies a bounded semantic composition: title, optional kicker and subtitle, and heading, body, callout or caption paragraphs. The Host computes the native document styles and exact ranges.
- The complete approved composition is bound to one pinned OAuth grant. The operation verifies a newly created private file, an empty tab, its revision, the exact text and explicit typography after the write, and owner-only permissions. An uncertain result is not retried.
- The readback resolves omitted redundant inline typography against the exact native paragraph named style and NORMAL_TEXT from the same document revision; absent or ambiguous style evidence still fails closed. The readback does not certify the visual page layout. Inline images, tables, charts and complex editing are deferred.

## Model Experience

### Connected Google Workspace tools

#### What the model sees

When the package and `googleApi` service are mounted, the model receives stable JSON tool schemas for practical Gmail, Calendar, Drive, Contacts and document reads and private-copy text append and styled creation plus the bounded advanced request tool. The model sees only operation arguments and secret-free API results. Authorization is performed by the human through Phoenix Settings and remains outside the model request.

##### Tool schemas

```markdown
See the generated Google Workspace entries in [the tool catalog](../../../docs/tool-catalog.md#phoenix-aidsh-tool-google-workspace).
```

#### Token effect

Loaded tool schemas add a fixed prompt cost. Google account data enters the conversation only after an explicit tool call and large response bodies are bounded before rendering.

#### KV Cache effect

Tool definitions remain prefix-stable while the package is mounted. OAuth state never enters the reusable prefix; API results append after the tool call.

## Known Limitations and Deferred Work

- Google OAuth survives normal Phoenix restarts through the Host-owned durable grant and silent token refresh. The default local credential provider is owner-only but not isolated from deliberately malicious same-UID processes; deployments needing that stronger boundary should use an OS-isolated provider.
- Google installed applications request the configured Workspace scope set in one consent ceremony; a capability whose scope was not granted fails closed and requires an explicit reconnect to change consent.
- Sheets and Slides dedicated tools remain read-only; Docs supports private-copy append and new styled creation as narrowly scoped write workflows. Less common operations use the existing bounded `google_workspace_request` and mutation review.
- The advanced request tool deliberately does not accept arbitrary URLs, caller authentication headers, cookies, or caller-selected OAuth scopes.
