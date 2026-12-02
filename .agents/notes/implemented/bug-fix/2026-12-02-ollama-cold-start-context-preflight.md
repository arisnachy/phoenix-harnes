# Ollama context checks before model startup

English | [中文](2026-12-02-ollama-cold-start-context-preflight.zh.md)

The local proxy validates an Ollama chat request and its context budget before acquiring the runtime lease and starting the model. A request that cannot fit returns the typed context error without starting a process or reaching Ollama. The queue slot is released for the next request. The proxy still checks for a model switch after startup and applies the latest thinking preference.
