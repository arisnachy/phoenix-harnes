# PHOENIX desktop latency report

Offline analysis for an authorized synthetic measurement. It reads a bounded newline-delimited metrics file. It does not scan chats, call Ollama, make network requests, or replay a prompt. No trace files, machine-specific authorization, or personal data belong in Git.

Run `node informe.test.mjs` for the regression checks. Run `node informe.mjs <trace.ndjson> [<ui.json>]` for a report; the optional UI observation must come from the same foreground synthetic turn.

The trace requires unambiguous Host-to-native correlation. Host composition counts are not Ollama token counts. In particular, the serialized runtime context includes attribution metadata that is not sent to the model. Absence of cache data is not zero; missing terminal metrics do not prove cancellation. The first bridge event can be a tool call and is not actual screen paint. The report deliberately returns no_concluyente when it cannot establish the dominant stage.

To compare before and after, run the same task with the same model, history, permissions, tool selection, run configuration, and cache state. Separate cold and warm rounds; do not use fabricated UI timing.
