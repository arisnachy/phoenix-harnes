# Ollama tool history after the tool menu closes

English | [中文](2026-12-02-ollama-tool-history-replay.zh.md)

Tool capability determines how the proxy represents prior tool calls and results. Tool choice and the current menu determine whether the model may generate another call. For a model without native tool support, the proxy still converts history to labeled text when the current turn offers no tools. These labels keep observations distinct from instructions. Native-tool models retain native message roles, and an unmatched result ID remains an error.
