# Cardio Report implementation plan

> Use test-driven development and verification.

Goal: render a professional evidence-preserving clinical research report from the ECG-FM local path.
Architecture: verified digital input and model receipt; deterministic vector PDF output from actual samples; host validates receipt hashes and attaches PDF. Separate clinical qualification from software correctness.
Stack: Python matplotlib already pinned in ECG runtime, TypeScript Host and tool attachment interface.
Spec: docs/superpowers/specs/2026-12-27-cardio-report-design.md

1. Test rendering rejects invalid score windows; real signal with 12 leads, 2 windows produces 3 PDF pages (summary plus both trace pages), PDF hash, correct labels and research warning. Run unittest before implementing. Never use fake waveform or score thresholds.
2. Implement worker report rendering with true time and mV axes, calibrated axes geometry; all windows preserved, no clipping without notice. Quality check on flat subset. Include score table; no unsupported anatomical claims or values. Add exact source and output hashes and verify in Python/Host.
3. Host and local tool: test PDF receipt mismatch and exact native attachment; attach result automatically in local_ecg_expert. Verify existing local-only route and JSON safety.
4. Independently qualify automated fiducial/territory rules with real public annotated ECGs (PTB-XL/PTB-XL+, QTDB); present absent/unqualified findings as such. No absolute lesion localization. Add reviewed schematic and annotations only with defensible measured evidence; validate normal and abnormal families plus ambiguous records, no diagnostic claim from raw scores.
5. Run focused suites and builds, render/inspect PDF, demonstrate real Desktop when idle; publish exact verified branch normally to MAIN/STABLE, check actual updater. Never interfere with running user GPU session.
