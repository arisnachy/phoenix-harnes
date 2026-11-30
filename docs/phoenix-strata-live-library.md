# Strata live library (first delivery)

PHOENIX reads the official local Strata MCP `strata_models` result, not a hard-coded model list. Strata's own signed feed/cache remains the source of truth. New variants are displayed after upstream control refresh and the five-minute PHOENIX cache expires. Failed refresh uses the last in-process snapshot, clearly marked stale.

Set the host environment `PHOENIX_STRATA_SOURCE` to the absolute path of an official installed control/source checkout containing setup.py and tools/strata_mcp.py (or its parent). Optionally set `PHOENIX_STRATA_PYTHON` to an absolute Python 3.10+ executable. Common checkout locations are probed. No downloaded Python is executed by PHOENIX and no credentials are returned. Strata may need its official update procedure to refresh its signed feed cache.

This is a read-only library increment. It deliberately does not map Strata models to Ollama install IDs or claim compatibility from the catalog. Packaged Control discovery, verified installation/update lifecycle, persistent cache, model installation/start/stop, provider registration and real hardware inference are remaining release gates.

Upstream: https://github.com/Niko1221/Strata/blob/v0.2.23/docs/MCP_SERVER.md
