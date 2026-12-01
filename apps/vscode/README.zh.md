# 适用于 VS Code 与 Cursor 的 PHOENIX HARDNESS

[English](README.md) | 中文

此扩展会在 Explorer 中添加 PHOENIX 面板，其中包含安装或更新 PHOENIX、启动已安装的本地 harness，以及打开其 Web 界面的命令。在 Windows 上，它会发现单行安装程序的默认位置；也可以通过 `phoenix.installPath` 选择另一个 checkout。

安装 CI 固定的 `@vscode/vsce` 版本后，使用 `pnpm --filter phoenix-hardness-vscode run package:vsix` 打包 VSIX。此扩展不包含凭据，也不会读取 PHOENIX 凭据存储。

## 本地行内代码建议

启动 PHOENIX，选择已安装的本地模型，并在用户设置中启用 `phoenix.localInlineCompletion`。在受信任的本地工作区中，从编辑器命令面板执行 **Trigger Inline Suggestion**，然后按 Tab 接受建议。扩展只向受管理的回环推理网关发送有界的光标前后文本，不会回退到云端。它不响应自动键入触发，每次仅允许一个请求，取消过期请求，且未经编辑器接受不会应用代码。这是基于聊天的插入，而不是原生 FIM。

## 当前限制

此集成负责控制本地运行时并提供手动本地代码建议。在通过已验证身份的 IDE RPC 投影实现之前，会话、diff、批准与团队视图仍保留在 PHOENIX Web UI 中。
