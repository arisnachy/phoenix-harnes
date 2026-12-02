# Optional NVIDIA capabilities

English | [中文](phoenix-nvidia-capabilities.zh.md)

## Discovery and trust

PHOENIX keeps the existing orchestrator, permissions, model providers and sandbox.
The official metadata catalog is refreshed every six hours if
`PHOENIX_NVIDIA_CATALOG_SYNC=1` is configured. Failed refreshes retain the last
complete snapshot. Metadata is not proof of signature validity. Managed skills
are verified at discovery and load using a separately trusted pinned certificate;
an invalid bundle is not exposed. Configure `PHOENIX_NVIDIA_CERTIFICATE` and
`PHOENIX_NVIDIA_CERT_SHA256`. No unattended installation of remote instructions.

## Native tools and configuration

Set `PHOENIX_NVIDIA_NATIVE_TOOLS=1` and provision the selected local service
independently. Configure its loopback origin using
`PHOENIX_NVIDIA_RETRIEVER_ORIGIN`, `PHOENIX_NVIDIA_DYNAMO_ORIGIN`,
`PHOENIX_NVIDIA_TENSORRT_ORIGIN` or `PHOENIX_NVIDIA_CUOPT_ORIGIN`.
cuOpt submission additionally requires `PHOENIX_NVIDIA_CUOPT_SUBMIT=1`.

- `nvidia_discover`: live reachability and task hints, not execution proof.
- `nvidia_rerank`: rank existing passages without changing their evidence.
- `nvidia_specialist_inference`: bounded local inference, not a provider switch.
- `nvidia_optimize_submit`: explicitly authorized optimization submission.
- `nvidia_optimize_result`: read one result; validate solver constraints.

Use the ordinary scoped tool registry and existing authorization. The model
cannot choose an arbitrary endpoint. Avoid secrets, unauthorized private data,
and automatic retries of ambiguous submissions. If unavailable or busy, prefer
existing appropriate tools. One native call at a time is not a GPU memory lease.

## Diagnostics and acceptance

The CLI supports `dsh nvidia doctor`, `catalog-sync`, `resource-advice`,
`service-probe`, `data-probe`, `sandbox-probe`, `verify`, `install`,
`rerank`, `chat`, `cuopt-submit` and `cuopt-solution`.
Settings shows sanitized local catalog and latest CLI execution observations.
Resource advice remains advisory; OpenShell probing does not replace the
same-world sandbox. Service deployment, resource leases, production GPU dispatch,
native execution telemetry, OpenShell policy enforcement and real hardware
acceptance are pending. A health probe or request ID is not a successful result.
Do not promote without normal CI and actual runtime validation.
