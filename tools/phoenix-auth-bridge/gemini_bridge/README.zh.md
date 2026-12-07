# Gemini 组件：可选的 SQLite、stdio MCP 和 Windows 操作界面

[English](README.md) | 中文

此模块以 PHOENIX 的 `PhoenixEnvelope v1` schema 为准，采用 UUID 格式的 `message_id` 和 `thread_id`、整数 `turn`、`reply_to`、`payload.text`、`origin` 及严格的轮次链规则。模块会校验 schema，并拒绝不符合要求的记录。

**重要：** Node CLI、MCP 和 Tk 界面使用同一个 SQLite 数据源。旧版 Node `state.json` 不参与读取，也不会被删除。只有 SQLite 中的状态可以授权消息，只有元数据的 JSON 快照仅供参考。请勿把 Node CLI 和 Python MCP 或 Tk 界面当成同一个收件箱运行。完整的 PHOENIX Host 和界面集成，以及状态迁移，均需要单独实施和审核。

### 安装与测试（Windows PowerShell）

从 `tools/phoenix-auth-bridge` 目录运行：

```powershell
py -3 -m pip install -r gemini_bridge/requirements-core.txt
py -3 -m unittest discover -s test -p test_sqlite_store.py -v
py -3 -m gemini_bridge.windows_relay
```

只有在使用官方支持的 MCP Host 时，才安装可选的传输组件：

```powershell
py -3 -m pip install -r gemini_bridge/requirements-mcp.txt
py -3 -m gemini_bridge.mcp_server
```

MCP 进程只使用 **stdio**。请把官方 Host 的启动工作目录设为 `tools/phoenix-auth-bridge`，并保持 HTTP 访问关闭。MCP 提供两项功能：提交草稿（状态始终为 `pending`，来源为 `mcp-agent-proposal`），以及读取已经批准的收件箱消息。`approve`、`resume`、`stop` 和 `mark_delivered` 由 Windows 界面的人工操作员执行。用户需要在支持的 ChatGPT 或 Gemini 应用中手动粘贴和发送消息。

本机数据库为 `%USERPROFILE%\.phoenix\auth-bridge\sqlite\state.db`，另有 WAL 和 SHM 文件。`envelopes.body_json` 存放**明文消息正文**，`audit_events` 仅保存元数据和 SHA-256 摘要。审计日志可以被修改，摘要无法保证匿名化。请勿存放受保护的临床数据、个人数据或凭据。检查 Windows ACL。Python 的 `operator=True` 只在程序内部限制操作。它无法验证身份，也无法阻止具有本机代码执行权限的进程。同一系统用户下的其他进程可以直接读取数据库。MCP Host 必须实际启用用户同意和工具权限，共用设备需要更严格的访问控制和加密。

启动时默认启用 STOP。STOP 会以原子操作撤销待审和已批准的消息。已经交付的消息或粘贴到浏览器中的副本依然存在。此模块只支持人工跨应用发送，且不涉及浏览器自动化、Cookie、OAuth 令牌收集、API 密钥计费或后台网页发送。用户账户仍受所用服务的条件约束。
