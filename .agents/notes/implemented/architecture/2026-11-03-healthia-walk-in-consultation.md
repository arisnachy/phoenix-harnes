# Agent Note: HealthIA walk-in consultation with locally encrypted patient documents

Status: implemented

English | [中文](2026-11-03-healthia-walk-in-consultation.zh.md)

2026-11-03 | PHOENIX Health pilot | PHOENIX remains a universal harness.

## Problem

Clinicians need one authorized local visit view for patient history and attachments, while patient material must remain outside general Kira chat and external AI services.

## Decision

The existing authenticated local clinic gains a clinician-first `Mi consulta` page. It combines patient selection, quick patient creation, visit creation, prior signed plans, pending follow-ups and a chronological view of encounters, orders, prescriptions and patient-provided attachments. It does not expose patient records to the general Kira chat.

## Document boundary
PDF, PNG, JPEG, WebP only; 5 MiB maximum, 100 per patient. A bounded authenticated JSON upload performs strict base64 checks and file-signature inspection. Files are AES-256-GCM encrypted with identity-scoped AAD inside the same SQLite database. Downloads require clinician/psychologist patient and encounter authorization. The existing consistent SQLite backup includes the attachment table. No mail, external AI or patient portal transmission occurs.

## Alternatives considered

Routing patient documents through general Kira chat or an external AI service was rejected because those paths are outside the authenticated clinic's patient and encounter authorization boundary.

## Consequences

The local pilot keeps uploaded documents encrypted and clinician-authorized, but excludes automated diagnosis, prescriptions, emergency handling, patient-portal transmission, formal off-site backups, and validated real-patient care.

## Constraints
- Uploaded documents are patient-provided and pending clinical review, never treated as verified findings or diagnoses.
- No autonomous prescription, diagnostic or emergency handling.
- The module is a local pilot, not validated for real patient care.
- Large files, antivirus scanning, formal encrypted off-site backups, patient identity linking, physician-side review attestations and patient portal integration are future work.

## Verification
Run the Node health-store and health-ui suites, then host/client TypeScript build and the repo's relevant UI and security gates. Exercise wrong role, unassigned patient, malformed MIME and persistence restart, then review the full clinical flow in-browser.
