# PHOENIX Genesis · Document Intake v0.1

English | [中文](phoenix-genesis-document-intake.zh.md)

Genesis can read **authorized institutional documentation**, extract explicit findings, and submit them for human review without inventing departments or replacing existing systems.

## Supported formats

- UTF-8 plain text (`.txt`) and Markdown (`.md`).
- DOCX (text from `word/document.xml`, extracted locally from OpenXML).
- PDF **with a text layer**, when the local `pdftotext` executable is installed. On Windows, install a trusted distribution of Poppler and make `pdftotext.exe` available on PATH. If the extractor is missing, Genesis reports that no backend is available and **does not pretend to have read the PDF**. Scanned PDF with OCR, DWG, IFC, and BIM require additional adapters. Visual interpretation of plans **does not work yet**.

The engine accepts internal or public documents already recorded in Evidence with a SHA-256 fingerprint and a validated status. It rejects any source changed since validation. It **does not accept** documents classified as restricted, résumés, payroll, clinical records, credentials, patient data, or other personal records.

### What it extracts

It finds explicit statements that begin with labels such as `Departamento:`, `Área:`, `Software:`, `Sistema:`, `Comité:`, `Procedimiento:`, `Informe:`, `Sede:`, `Edificio:`, `Camas:`, `Consultorios:`, and `Servidores:`. It does not infer organizational structures from an ambiguous paragraph.

Each finding includes an identifier, category, value, **line number**, and proposal status. Extraction does not send data to external models and **does not store the full text** in Genesis SQLite. It stores only bounded explicit proposals and the source document's fingerprint.

## Workflow

1. Register an authorized TXT, MD, DOCX, or PDF in **Evidence**.
2. Validate the file and its classification according to the institution's process.
3. Open **Documentos 360°** in the local console.
4. Specify `documentId`, `evidenceId`, the absolute path, and the file type.
5. Select **Analizar sin guardar** to generate a verifiable preview.
6. After approving the reading, select **Guardar propuestas para revisión**.
7. Select a finding and accept or reject it. For a department, specify an ID, site, and function. For software, specify a system ID. Registration requires administrative approval.
8. The new system remains in `pending-authorization` and is **not** considered connected. A registered department still needs verified owners, procedures, and resources before it can operate.

The engine does not create units during a preview. Rejecting a finding does not change the organizational chart. Approved changes and the decision are recorded in the Genesis audit log.

### Authenticated local API

- `POST /v1/documents/preview`: inspect without writing.
- `POST /v1/documents/inspect`: record proposals with `approved: true`.
- `GET /v1/documents/findings?organizationId=...&documentId=...`: look up findings by institution.
- `POST /v1/documents/decide`: make an explicit `accept/reject` decision, with `recordId` and `siteId` to register a unit when applicable.

The API is accessible only from the console on localhost and is protected by the Genesis administrator key.

## Critical limitations

1. Recognizing explicit headings is not the same as understanding an entire document. Proposals may be outdated or out of context; every proposal requires review.
2. Pattern-based detection of private data is **preventive, not exhaustive**. Never upload records or sensitive documents to this version. A per-organization encrypted vault, purpose controls, and permissions for HR and health are still needed.
3. PDF extraction does not include OCR without a verified backend. The engine does not interpret plan geometry, BIM objects, equipment in photos, or diagrams.
4. It does not invent job titles, users, licenses, rates, shifts, or servers.
5. It does not create or send official reports, clinical orders, or financial transactions based on findings.
6. The document system still needs a viewer with page references and an isolated extraction and AI assistance process.

## Tests

~~~powershell
node --test scripts/phoenix-genesis-document-intake.test.mjs
~~~

Tests cover synthetic TXT and DOCX documents, SHA-256 integrity, institutional isolation, rejection of personal content, idempotence, auditing, administrative authorization, rollback, and real operations of the local HTTP API.

This module is a **testable phase** of universal Genesis. It is not a complete digital hospital or a guarantee of extraction for every format.
