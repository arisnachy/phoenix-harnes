# Strata live library (first delivery)

English | [中文](phoenix-strata-live-library.zh.md)

PHOENIX reads the official local Strata MCP `strata_models` result, not a hard-coded model list. Strata's own signed feed/cache remains the source of truth. New variants are displayed after upstream control refresh and the five-minute PHOENIX cache expires. Failed refresh uses the last in-process snapshot, clearly marked stale.

Set the host environment `PHOENIX_STRATA_SOURCE` to the absolute path of an official installed control/source checkout containing setup.py and tools/strata_mcp.py (or its parent). Optionally set `PHOENIX_STRATA_PYTHON` to an absolute Python 3.10+ executable. Common checkout locations are probed. No downloaded Python is executed by PHOENIX and no credentials are returned. Strata may need its official update procedure to refresh its signed feed cache.

This is a read-only library increment. It deliberately does not map Strata models to Ollama install IDs or claim compatibility from the catalog. Packaged Control discovery, verified installation/update lifecycle, persistent cache, model installation/start/stop, provider registration and real hardware inference are remaining release gates.

Upstream: https://github.com/Niko1221/Strata/blob/v0.2.23/docs/MCP_SERVER.md

## Managed Terminal maintenance

The Strata tab exposes explicit installation, update check and update actions. Terminal bootstrap is pinned to official v0.2.23 installer SHA-256/size, uses its own signed component verification, and does not change PATH. Installed Terminal discovery uses its private Python. The signed feed is checked when browsing after six hours; set PHOENIX_STRATA_AUTO_UPDATE=1 to apply official updates instead, without --stop-model or --force. A private persistent catalog cache is marked stale if the local control is unavailable; cached compatibility and installed state are not authoritative. Operations are single-flight in the running Host. No claim of automatic inference registration or model lifecycle yet.

## Installed-model activation

The local selector discovers exact installed Strata variants using live `strata_models` and `strata_status`, admits only ready loopback/no-key configurations with supported fit and a known effective context, and launches the selected variant through the official MCP `strata_start` on a dedicated loopback port. A model label in the composer displays ⚡ Strata only when the matching process reports a loaded model and unchanged context; the local OpenAI proxy routes chat completions to that process. No automatic substitution of Ollama/GGUF artifacts, no force-stop, and no cloud fallback. New weight downloads, authenticated external configurations, full tools/vision capability calibration and Windows inference validation are separate release gates. Existing installed configurations are discovered automatically; installation of new weights still uses the official Strata setup. 

## Automatic preparation

Entering the Strata library bootstraps the pinned official Terminal when absent, and official maintenance applies available updates by default unless PHOENIX_STRATA_AUTO_UPDATE=0. The library confirmation authorizes only the selected exact variant; installation resolves the official family/model pair, checks live fit and the official disk/context plan, follows the native resumable installation job, registers the completed configuration and starts it when local inference is enabled. Maintenance is deferred during managed installation or a resident Strata server. Existing active requests are never forcibly stopped. Authenticated external configs, full capability calibration and real hardware validation remain pending.
