# Keep successful local tool discovery through an empty follow-up

English | [中文](2026-12-02-local-tool-discovery-empty-receipt.zh.md)

When the model window cannot fit every authorized tool schema, the local request prioritizes the most recent discovery that actually selected tools. An error, no matches, or a receipt requiring an exact name no longer displaces a useful earlier result. Only schemas already admitted by the scoped registry are eligible, and the tool result history remains unchanged.
