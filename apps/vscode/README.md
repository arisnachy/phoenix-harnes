# PHOENIX HARDNESS for VS Code and Cursor

English | [中文](README.zh.md)

This extension adds a PHOENIX panel to the Explorer with commands to install or update PHOENIX, start the installed local harness, and open its Web interface. On Windows it discovers the default one-line installer location; another checkout can be selected through `phoenix.installPath`.

Package a VSIX with `pnpm --filter phoenix-hardness-vscode run package:vsix` after installing the pinned `@vscode/vsce` release used by CI. The extension does not contain credentials and never reads the PHOENIX credential store.

## Local inline code suggestions

Start PHOENIX, select an installed local model, and enable `phoenix.localInlineCompletion` in user settings. In a trusted local workspace, invoke **Trigger Inline Suggestion** from the editor command palette and accept the suggestion with Tab. The extension sends only a bounded prefix and suffix to the managed loopback inference gateway, never to a cloud fallback. It skips automatic typing triggers, allows one request at a time, cancels stale requests, and never applies code without editor acceptance. This is chat-based insertion, not native FIM.

## Current limit

This integration controls the local runtime and offers manual local code suggestions. Conversation, diff, approval, and team views remain in the PHOENIX Web UI until their authenticated IDE RPC projection is implemented.
