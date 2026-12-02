# Optional NVIDIA capabilities

This additive bridge uses the existing launcher and user skill root; no normal boot side effects, new dependencies, drivers or services. Existing model providers, sandbox, GNOSIS, HARDNESS and ORION remain unchanged.

Commands: `dsh nvidia doctor`, `dsh nvidia verify SKILL_DIR CERT SHA256`, `dsh nvidia install SKILL_DIR CERT SHA256`, `dsh nvidia data-probe`, `dsh nvidia sandbox-probe NAME`.

Use the official [NVIDIA skill signing instructions](https://docs.nvidia.com/skills/signing-agent-skills). Install model-signing separately in an approved environment; supply a publisher certificate and independently approved SHA-256 pin. Never obtain the pin from the same untrusted bundle. The bridge checks all files without ignore-unsigned-files, stages and rechecks the exact copy, refuses overwrite, and does not grant execution authority. Review scan/skill card, and reverify before use after changes. The signature is not a security review.

Data-probe runs actual tiny cuDF and cuVS operations using the active Python executable. It reports failures and measured elapsed time, not speedup estimates. NVIDIA-smi reports actual device memory in MiB; CLI presence alone is not a usable runtime. OpenShell probe only reaches and executes a fixed echo in an existing named sandbox; it does not establish effective security policies. No automatic fallback to an unconfined sandbox.

Scope of this increment: CLI bridge, native standard/code skill, direct tests. Remaining: managed upstream catalog synchronization and ongoing verification at skill dispatch; native OpenShell runtime policy adapter; production data/retrieval backends and resource leases; TensorRT/Dynamo/cuOpt service adapters; telemetry integration and hardware/Windows acceptance tests. Do not promote until ordinary CI and explicit real-runtime checks pass.
