# Phoenix · Universal editorial PDF system (v1)

English | [中文](phoenix-editorial-pdf-system.zh.md)

## Goal

A PDF is not finished just because a rendering engine can open it. It must be readable, faithful to its sources, and deliberately laid out. This capability is **a shared service** of the Phoenix harness, not a behavior limited to medical research.

## Presentation profiles

**Publication principle:** covers, pages, headers, and footers intended for external readers never display internal labels such as “Phoenix Research Studio” or “Professional Edition,” or promotional claims such as “verifiable document.” The actual author, title, institution, journal, and affiliations identify the document. Technical provenance belongs in the internal generation receipt, not in the manuscript.

**Available modes:**
- `academic`: rigorous university documentation, following APA 7 or other institutional rules, without a decorative cover.
- `journal`: neutral manuscript for editorial review, with no commercial styling or forced table of contents. This is the default when `document_type: "journal_manuscript"` is set or a target journal is identified, unless the user chooses otherwise.
- `hybrid`: a scientific report intended for reading, with supported figures and tables and a restrained editorial cover.
- `editorial`: a report, popular publication, or deliverable for external readers with a more distinctive visual identity.

- `academic`: prioritize binding editorial requirements from the user, university, or journal. Do not add creative covers, colors, or graphics that conflict with APA, Vancouver/ICMJE, or institutional instructions.
- `editorial`: contemporary design, polished cover, consistent grid, clear heading hierarchy, navigation, and traceable charts and tables. Intended for reports, proposals, popular publications, assessments, commercial deliverables, and business materials.
- `hybrid`: bibliographic rigor and scientific writing with restrained editorial styling. Prefer this mode when the user wants a professional, modern-looking scientific report and no strict institutional template applies.

## Modern style catalog (`design_preset` selector)

Two dimensions are independent: the editorial delivery mode (`presentation`) and the cover's design tokens and vector illustration (`design_preset`). A `hybrid` document can therefore use any of the eleven visual identities without changing the content or citations.

| Value | Cover identity | When to use it |
| --- | --- | --- |
| `auto` | Deterministic contextual selection | Recommended: choose by document type and title subject |
| `editorial_navy` | Ink blue, green orbit, gold accent | Journals, books, monographs, and general reports |
| `clinical_teal` | Clean background, vertical band, precision circles | Health, science, clinical work, and evidence reviews |
| `executive_amber` | Dark header, angular geometry, amber accent | Strategy, public policy, business, and executive reports |
| `minimal_graphite` | Editorial white, fine lines, restrained type | Theses, technical analysis, and extended reading |
| `creative_coral` | Eggplant and coral contrast, asymmetric shapes | Culture, design, popular writing, and creative proposals |
| `journal_ink` | White with a fine ink grid and blue-gray accent | Scientific reports with editorial styling |
| `research_violet` | Academic violet and dot matrix | Data science, education, and quantitative analysis |
| `biotech_green` | Botanical green and vector circle | Biotechnology, natural sciences, and environmental health |
| `ocean_blue` | Ocean blue and wave geometry | Environment, engineering, and technology |
| `terracotta_report` | Earth tones and asymmetric blocks | Social science, reporting, and humanities |
| `clinical_white` | Clean white with a muted turquoise accent | Health and clinical reports intended for reading |
| `academic_classic` | No decorative design | Only with `presentation: "academic"` |

Automatic selection uses the **document type** first, then non-sensitive keywords from the title. It uses no randomness and does not silently change identity between retries. An explicit preset lets users keep the same identity across documents; `academic` mode overrides visual preferences.

Example report model:

```json
{
  "title": "Informe de política sanitaria",
  "presentation": "hybrid",
  "design_preset": "executive_amber",
  "document_type": "policy_report"
}
```

This example shows presentation fields only. Publication requires sections, verifiable references, and the other data validated by `phoenix_research_publish`.

## Automated checks

CI runs the publisher on Windows and Ubuntu. It checks five visually distinct covers using rasterized PDF hashes, visible titles and metadata, content within page boundaries, PDF/DOCX integrity, the `auto` path, and preservation of strict academic formatting. A pixel comparison alone does not justify `visual_page_review: passed`. A human or an evaluator that can see rendered pages must conduct the additional editorial review.

**Current scope:** these presets run in `phoenix_research_publish`. Other Phoenix producers may adopt the composition service and reuse its visual language; this does not show that every existing producer already uses the covers.

## Composition rules

1. **Cover:** a vector masthead, clear title, subtitle when supplied, and only supplied metadata. Never invent logos, authors, or affiliations. Avoid covers consisting of a single line lost in the middle of the page.
2. **Typography:** a clear heading hierarchy, contrast, and comfortable body text of roughly 10.5–11 points on A4. Use proportionate leading, good Unicode support, and local fonts with fallback.
3. **Consistent palette:** dark blue `#142b3a`, teal `#117e84`, restrained amber `#d59a54`, and soft background `#f7faf9`. Never use color to imply unwarranted statistical certainty.
4. **Grid:** safe margins, with headers and footers outside the reading area. Preserve indentation, avoid widows and orphans, and keep headings with the text that follows.
5. **Tables:** weight column widths by content rather than using equal widths for lengthy explanations. Repeat headers, wrap text, and break only between complete rows. If a table is too wide, prefer readable evidence blocks without altering the data.
6. **Charts:** use real numbers, populations, periods, and sources only. Show units, axes, provenance, and interpretation limits. Do not fabricate data or add ornamental charts.
7. **Contents and sections:** use linkable bookmarks, consistent headings, page numbers, and understated separators. DOCX, HTML, and PDF must convey the same information.
8. **References:** keep DOI/URL, citation style, and correspondence with in-text citations. Do not generate a fictional bibliography.
9. **Phoenix identity:** do not confuse the authorship mark with a real institution or with the person who commissioned the report.

## Verification contract

Before `REPORT_READY`, verify PDF and DOCX headers, A4 or Letter size, nonempty content, links and tables, and the absence of clipping, overflow, and overlaps. Distinguish automated structural validation from actual visual review. Keep `visual_page_review` at `not_performed` if the pages have not been rendered and inspected.

Fidelity comes before design. A modern appearance does not turn a narrative review into a systematic review or justify unsupported findings.

## Continuity

Presentation belongs to a universal document schema. The scientific producer can keep its current data model, but the same composition engine should support books, financial reports, technical documents, projects, business plans, and commercial proposals. The structured document is the source of truth; the PDF is a render, not the primary source.

## Tables, charts, and scientific preparation

Presentation is independent of citation style. Give each table and figure a number, a readable title, a traceable bibliographic source, and notes. When the author supplies original data, record units, `sample_size`, method, abbreviations, `interval_label`, and `statistical_note`. The editor **never invents values, percentages, sample sizes, confidence intervals, statistical significance, or affiliations** to fill visual space.

Supported charts are `bar`, `horizontal_bar`, `line`, `scatter` (requires numeric `x_values` aligned with `values`), and `forest` (requires estimates, `ci_low`/`ci_high` bounds, and `method`). For other figures, use a specialized graphics tool rather than fabricating data. Draw error bars only with real bounds and an `interval_label`; do not assume an unidentified interval is a “95% CI.” PDF and HTML include captions; editable Word preserves the data and marks header rows to repeat.

The output is laid out for **editorial review**; it does not imply acceptance, peer review, independent data verification, or automatic compliance with a specific journal. Before submission, check the current author guidelines, ethics, consent, authorship, word limits, structured abstract, separate table and figure files, and final human review.
