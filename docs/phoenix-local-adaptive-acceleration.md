# Adaptive local acceleration

Windows x64 managed GGUF can try the pinned Vulkan b10964 runtime after detecting a supported display adapter and probing devices. CPU remains intact; startup health failure triggers CPU fallback with a ten-minute GPU retry cooldown. One slot preserves context; generation and prefill CPU threads are bounded. Disable with PHOENIX_LOCAL_ACCELERATION=cpu. Ollama remains untouched. Existing RAM admission remains conservative. Actual offload and tokens/s require Windows hardware validation. No Strata, LocalAI or CUDA-specific integration is claimed.
