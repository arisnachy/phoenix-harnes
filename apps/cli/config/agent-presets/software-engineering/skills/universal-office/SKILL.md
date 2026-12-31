---
name: universal-office
description: Use for professional office deliverables, editable Word, Excel, PowerPoint, PDF, document conversion, data analysis and reports across domains.
---

# Universal Office

Use existing tools before inventing exporters. Discover authorized connectors and skills from the current tool catalog. For connected documents use the appropriate native connector, preserve the source and respect permissions. For local work, inspect the existing workspace and runtime, then choose the best available maintained engine: python-docx for DOCX, openpyxl or XlsxWriter for XLSX, python-pptx for PPTX, Pandoc for supported document conversion, and LibreOffice for compatible rendering/conversion. Check actual availability before use; do not claim these optional programs are installed, download dependencies silently or bypass sandbox permissions.

Prefer actual editable artifacts to prose or screenshots. Keep source files and work on copies unless an overwrite is requested. Use native PHOENIX Office tools for default local creation, reading and bounded copy editing; the existing Space exporter remains an option for simple Space deliverables, not a full Office editor. For advanced requirements use an available specialist engine. If no engine is available, explain the precise blocker and give the best supported output.

For every deliverable, establish the requested audience, format and acceptance criteria. Use visual hierarchy, consistent typography, suitable charts and professional layouts. Validate formulas, totals, references and data fidelity. Reopen files with an independent parser or render when available; inspect pagination, text overflow, chart labels and compatibility. Do not declare visual validation unless actually performed. Save outputs in the authorized workspace, provide actual artifact references and disclose unresolved limitations. Do not claim an email was sent or a document uploaded without a successful authorized tool result.

## Native PHOENIX workflow (first choice for local Office)

- Discover `phoenix_office_create`, `phoenix_office_read` and `phoenix_office_edit_xlsx` through the current authorized tool catalog. They create downloadable editable files and read or edit current user attachments without Python or an external service. For an explicitly selected local workspace use `phoenix_office_read_path` and `phoenix_office_edit_path`; these refuse files outside that workspace. Never use the browser to open a bare local filename.
- For a new XLSX, supply a meaningful theme and structured content with typed numeric values, real local formulas, sensible column widths, multiple sheets where useful and native editable charts referencing actual cells. Choose the visual style to fit the domain, not a fixed generic template. Charts must be readable, accurately labeled and sized for their intended use. Provide chart/table notes and sources when relevant; preserve locale/currency. Do not invent the user's data.
- For existing XLSX, read the exact source first, specify the sheet and cell plus explicit number/text/formula edits, and preserve the original workbook. Local paths require the SHA-256 returned by the reader. Never modify unrelated files; an unsupported workbook must not be rebuilt silently. No macro-enabled workbooks, hidden/protected target sheets or external links. The copied file's formula and chart caches are cleared for recalculation; the native tool does not execute Excel.
- For Word and PowerPoint, create actual editable DOCX/PPTX; provide a suitable professional structure and consistent appearance. For PDFs and notes, use the native formatted export or the specialist for complex/scanned content. If the tool reports a limited extraction, explain what is missing instead of inventing text.
- Verify the tool receipt and deliver the real artifact. For exact calculations or visual acceptance, independently recalculate or render with an available authorized local Office-compatible engine. Preserve scientific publishing requirements and use `phoenix_research_publish` for advanced research reports. Never certify a result that was not measured.

## Professional local engine bridge

Only for advanced capabilities not supported by the native tools, when the PHOENIX checkout is accessible, use the existing authorized terminal or Python runtime to invoke `python scripts/phoenix-office.py doctor` (use the actual interpreter on Windows, e.g. `py -3`). This reports real optional engine availability. If missing, use the normal approval flow for installing `scripts/requirements-office.txt` in an isolated environment; never install into system Python or request the user type technical commands when the authorized tool can do it. Existing connectors take precedence for native cloud work: Google Workspace, Outlook, OneDrive, SharePoint, Notion and Teams, as available. Call connector_list and respect capability/read-write status.

For local deliverables, write a bounded JSON spec in the authorized workspace, then run `python scripts/phoenix-office.py build spec.json output.docx` (or output.xlsx / output.pptx). The helper calls maintained python-docx, openpyxl and python-pptx engines directly and reopens the file before publishing; it refuses overwrites. Example schemas:

- DOCX: `{"title":"Report","sections":[{"heading":"Results","paragraphs":["Text"],"bullets":["Action"],"tables":[{"headers":["Item","Value"],"rows":[["A","10"]]}]}]}`
- XLSX: `{"sheets":[{"name":"Data","headers":["Item","Value"],"rows":[["A",10],["B",{"formula":"=SUM(B2:B2)"}]],"charts":[{"title":"Values","category_column":1,"value_column":2}]}]}`
- PPTX: `{"slides":[{"title":"Overview","bullets":["Action","Result"]}]}`

These are professional starting templates, not substitutes for advanced custom designs. A successful structural reopen is not visual verification; use an available converter/rendering tool to inspect layouts, and recalculate formulas with a suitable spreadsheet engine when needed. If the helper is unavailable, use an authorized installed engine directly or the existing Space baseline exporter. Deliver the real generated file via the existing workspace artifact system.
