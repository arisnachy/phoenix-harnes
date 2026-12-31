# @phoenix-ai/dsh-tool-google-workspace

English | [中文](README.zh.md)

Model-facing Gmail, Google Calendar, Google Drive, and bounded advanced Google Workspace tools over the Host-owned `ctx.googleApi` broker. This package never receives an OAuth access token, refresh token, authorization code, PKCE verifier, or arbitrary destination URL: the Host broker fixes each Google API root and required scope and injects the Bearer token only at the final network boundary.

The dedicated tools cover Gmail search/read/send, Calendar event listing/creation, Drive and Contacts search, and bounded Docs, Sheets, and Slides reads, plus explicit private-copy Docs text append. `google_workspace_request` is the escape hatch for Workspace operations not yet represented by a dedicated tool; it still accepts only one enumerated Google service and a relative path under that service.

## Dedicated document reads

- `google_docs_read` accepts an exact document ID or canonical sharing URL and returns bounded tab text and tables. Metadata-only mode lists tab identities without body content. Partial projections are explicit.
- `google_sheets_metadata` lists sheet IDs, titles and grid dimensions without reading cells. `google_sheets_read_range` requires an explicit sheet-qualified bounded A1 rectangle and retains literal typed values or formula text; it never evaluates formulas.
- `google_slides_metadata` lists ordered page IDs. `google_slides_read_page` reads bounded visible shape and table text from one exact page, excluding notes and image URLs. It does not certify visual fidelity.

These tools use fixed service paths and field masks, make only GET requests through the existing broker, and do not add OAuth scopes. Text and cells are untrusted data. A denied grant, malformed response, incorrect identity, or oversized raw response fails closed.

## Explicit private-copy Docs edits

- `google_docs_copy_append` requires the exact source document ID, a new private copy title, an existing tab ID, and the literal text to append. A complete user approval precedes the transaction.
- It requires the existing native Drive and Docs OAuth permissions on a single pinned grant. There is no automatic CLI/account fallback, sharing, mutation of the original, or replay of an ambiguous write.
- It verifies the account-owned root, owner-only permissions, source and copy text, exact revision-locked insertion, independent readback, and copy privacy after the write. Unsupported structures or uncertain outcomes fail closed. It does not certify visual formatting fidelity. More complex Docs, Sheets and Slides edits remain separate work.

## Model Experience

### Connected Google Workspace tools

#### What the model sees

When the package and `googleApi` service are mounted, the model receives stable JSON tool schemas for practical Gmail, Calendar, Drive, Contacts and document reads and private-copy text append plus the bounded advanced request tool. The model sees only operation arguments and secret-free API results. Authorization is performed by the human through Phoenix Settings and remains outside the model request.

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
- Sheets and Slides dedicated tools remain read-only; Docs private-copy append is the narrowly scoped editing workflow. Less common operations use the existing bounded `google_workspace_request` and mutation review.
- The advanced request tool deliberately does not accept arbitrary URLs, caller authentication headers, cookies, or caller-selected OAuth scopes.
