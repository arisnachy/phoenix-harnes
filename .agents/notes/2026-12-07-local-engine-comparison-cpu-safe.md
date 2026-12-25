# CPU-safe local engine comparison (first increment)

The existing Strata catalog, managed lifecycle, local proxy and benchmark are
reused. The new `scripts/phoenix-local-engine-recommend.mjs` consumes two
existing synthetic benchmark reports and caller-attested equivalent hardware,
artifact, workload and context. It returns a latency or throughput recommendation
only for available, admitted candidates with complete samples and, when requested,
a successful synthetic tool round trip. A single eligible candidate is not
evidence of superiority. Exact ties do not choose a winner.

Run the fixture tests without CUDA:
`node --test scripts/phoenix-local-engine-recommend.test.mjs`.

CLI: `node scripts/phoenix-local-engine-recommend.mjs comparison.json`.
The JSON input contains hardwareKey, artifactKey, workloadKey, contextTokens,
requiresTools, objective (latency or throughput), and candidates. Each candidate
contains the same keys identifying its measured environment, backend (ollama
or strata), available, admitted and report (full output of the existing
phoenix-local-benchmark.mjs). The caller must verify identities and admission;
the script does not perform these checks itself. Do not reuse reports after
hardware, engine, model or workload changes.

No production routing, device placement, configuration or model selection is
changed. Integration must obtain fresh host-owned admission and identity evidence,
preserve explicit model choice, and avoid concurrent competing residency or replay
of tool side effects. Real RTX performance and quality remain unverified.
