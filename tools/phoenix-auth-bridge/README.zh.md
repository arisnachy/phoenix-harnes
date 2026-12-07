# PHOENIX AUTH BRIDGE — 本机审批桥接（单一 SQLite 数据源）

[English](README.md) | 中文

**范围：** 用户控制的本机消息转发，用于用户分别登录的官方 ChatGPT 和 Gemini 应用。第三方代码无法通过桥接获取这些账户的会话。模型标签由用户填写，未经身份验证。

原型仅提供人工转发。它不会访问浏览器、查看 Cookie、提取 OAuth 令牌、调用 ChatGPT 或 Gemini、连接 API，或自动粘贴、点击和发送。Node CLI 的 `relay` 只输出批准后的文本，供用户手动复制。Node CLI 本身不提供 MCP 服务。请按各服务商的条件使用，账户仍受服务商的管理措施约束。

原版 Node 校验器采用无依赖的 JavaScript。Node CLI 通过本机子进程访问 SQLite，与 Python MCP 服务和 Tk 操作界面使用同一个数据源。需要安装 Python 3 和 `jsonschema`，MCP 可选。订阅服务的网页会话仍由用户在官方应用里操作。

## 安装与 Windows PowerShell 示例

在仓库根目录运行：

```powershell
py -3 -m pip install -r tools/phoenix-auth-bridge/gemini_bridge/requirements-core.txt
```

如果没有 Python Launcher，请安装 Python 3，并将 `PHOENIX_BRIDGE_PYTHON` 设为 Python 可执行文件。Node CLI 在 Windows 使用 `py -3`，在其他系统使用 `python3`，直接启动解释器。

```powershell
node tools/phoenix-auth-bridge/src/cli.mjs status
node tools/phoenix-auth-bridge/src/cli.mjs resume
'Hola Gemini, propongo revisar juntos este diseño.' | node tools/phoenix-auth-bridge/src/cli.mjs prepare --from chatgpt --to gemini --intent proposal
node tools/phoenix-auth-bridge/src/cli.mjs status
node tools/phoenix-auth-bridge/src/cli.mjs approve --id <UUID>
node tools/phoenix-auth-bridge/src/cli.mjs relay --id <UUID>
# Copy the displayed text yourself into the OFFICIAL Gemini UI and send it manually.
node tools/phoenix-auth-bridge/src/cli.mjs delivered --id <UUID>
# Enter Gemini's reply as NEW text via stdin with --from gemini --to chatgpt --reply-to <UUID>.
node tools/phoenix-auth-bridge/src/cli.mjs stop
```

首次执行 `status` 时，默认状态是 STOPPED。用户需要主动 `resume`，对每条消息执行 `approve`，并在手动交付后执行 `delivered`。`stop` 会撤销已经批准且尚未交付的消息。取回回复要求上一条已确认交付，双方严格交替，禁止分叉，每个会话最多 12 轮。工具只响应用户操作。

`%USERPROFILE%\.phoenix\auth-bridge\sqlite\state.db` 是唯一权威数据源。测试可以设置 `PHOENIX_BRIDGE_HOME`。旧版 `state.json` 被忽略，请停止并行使用，迁移需要单独处理。`sqlite/state_snapshot.json` 是以原子操作更新的元数据快照，可能短暂落后于已提交的 STOP。**只有读取实时 SQLite 才能授权操作。**

数据库存放明文正文。请勿输入凭据、医疗敏感数据或个人敏感数据。共用 Windows 设备上应检查文件系统 ACL。`status` 提供只含元数据和 SHA-256 摘要的审计信息，该日志仍可能被篡改。示例信任可以直接操作本机 shell 的用户，`local-operator` 只是参与者标签。若将来通过 HTTP、界面或 MCP 暴露特权操作，需要先实现身份验证、CSRF 防护、来源校验、访问控制和速率限制。

## 测试

```powershell
node --test tools/phoenix-auth-bridge/test/guard.test.mjs
cd tools/phoenix-auth-bridge
py -3 -m unittest discover -s test -p "test_*.py" -v
```

## Gemini 实现的集成要求

使用 `schema/phoenix-envelope.schema.json`，保留 `origin: manual-user-entry`、`reply_to`、经过校验的轮次顺序及审批和 STOP 语义。模型来源标签不能证明账户身份。Gemini 侧的 Python 组件应把传输和持久化接收的消息作为不可信输入，在展示任何待发转发内容前取得用户明确批准。日志应省略原始载荷，本机桥接服务默认只在本机工作。

**状态：** 这是独立的概念验证。Node CLI、Python MCP 和 Tk 界面共享 SQLite。PHOENIX 主界面、外部 MCP 客户端和 Windows 端到端验证仍待集成。当前验证使用本机数据，涉及 OpenAI 或 Google 账户的操作以及 `main` 和 `stable` 的发布均需单独处理。

## Gemini Python 组件与权威数据源

`gemini_bridge/` 提供使用 SQLite 的 stdio MCP 草稿和收件箱接口，以及供人工操作的 Windows Tk 界面。Node CLI、MCP 和 Tk 读取同一个实时 STOP 标记及审批状态。转发只读取 SQLite，导入旧版 `state.json` 中的会话需要单独审核。schema 支持 `origin: mcp-agent-proposal` 草稿，仍须人工批准。参见 [Gemini 桥接说明](gemini_bridge/README.zh.md)。

## 跨平台 stdio MCP 测试与只读 PHOENIX 面板

隔离测试 `test/test_mcp_stdio.py` 通过 SDK 完成真实的 `stdio` 握手，检查恰好公布两项非特权工具，验证 STOP 会阻止草稿，以及草稿未经人工批准时不可见、随后执行 STOP 时会立即撤销批准。测试不使用 ChatGPT 或 Gemini 账户。Ubuntu 和 Windows CI 通过 `.github/workflows/phoenix-auth-bridge.yml` 设置 `PHOENIX_REQUIRE_MCP=1`，要求安装 `mcp>=1.28,<2` 并执行测试。用户在自己的电脑中使用 Gemini CLI 需要另行验收。

Windows 上应在 Gemini CLI 实际调用的解释器中安装可选 MCP 依赖：

```powershell
cd tools/phoenix-auth-bridge
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r gemini_bridge\requirements-mcp.txt
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\launch-operator.ps1
```

[PHOENIX 界面集成要求](PHOENIX_UI_INTEGRATION.md)记录了 `gemini_bridge.mcp_server` 模块路径、`settings.json` 示例和 Windows 交互测试步骤。`apps/web/public/phoenix-auth-bridge.html` 从用户选择的本机文件读取快照。它是独立的**只读**页面，无法批准、停止或发送消息，也不参与主导航或 Host 身份验证。特权操作在直接访问 SQLite 的 Windows Tk 界面中执行。完整 Host 和界面集成需要通过发布验收。

## 按用户配置 Gemini CLI（需主动启用，Windows PowerShell 5.1）

请在 `tools\phoenix-auth-bridge` 中使用 Python 虚拟环境运行以下命令：

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\gemini_bridge\requirements-mcp.txt
powershell.exe -NoProfile -File .\configure-gemini-cli.ps1
# The previous command only PREVIEWS the settings. Read the paths before applying.
powershell.exe -NoProfile -File .\configure-gemini-cli.ps1 -Apply
powershell.exe -NoProfile -File .\verify-gemini-cli-windows.ps1 -ListGeminiMcp
```

安装程序只把 `phoenix-auth-bridge` 合并到当前用户的 `%USERPROFILE%\.gemini\settings.json`。它保留其他设置，建立本机备份并以原子操作替换文件。覆盖现有记录需明确使用 `-ReplaceExisting`。程序不读取凭据或服务商会话 Cookie。如果使用自定义目录，请将 `-BridgeHome` 设置为 Windows 界面通过 `PHOENIX_BRIDGE_HOME` 使用的同一目录。`-SettingsPath` 可用于隔离测试。

生成的配置使用 `gemini_bridge.mcp_server`、`trust: false` 和仅包含两项非特权工具的允许列表。Gemini CLI 的审批模式可能影响是否出现提示，因此 SQLite 中仍须保留 PHOENIX 的明确审批。Gemini CLI 和 PHOENIX 必须各自使用独立的网页会话。

在可信目录打开 Gemini CLI 后，通过 `/mcp` 检查服务器及其两项工具，然后单独启动 `launch-operator.ps1`。验证状态顺序：初始 STOP → 操作员恢复运行 → MCP 草稿待审批且收件箱为空 → 人工批准后收件箱显示消息 → 再次 STOP 后收件箱被阻止且批准被撤回。实际的 Gemini CLI Windows 使用情况需要用户手动验收。

MCP 进程运行时可选择检查本机网络：

```powershell
powershell.exe -NoProfile -File .\verify-gemini-cli-windows.ps1 -InspectNetwork
```

检查只显示 MCP Python 服务器进程监听的 TCP 套接字和绑定的 UDP 套接字。零监听结果无法证明账户使用符合服务商条款，也无法撤销已复制的文本。

**PHOENIX 主面板：** 静态查看器是只读的，操作员控制仍在本机 Tk 界面。未来的 Web 控制面板须使用 PHOENIX 现有、经过验证的 Host 会话，对每项操作执行 CSRF、来源校验和命令级权限检查，并在发布到 `stable` 前通过测试。公开 SPA 中的 bearer token 或未经验证的 `localhost` 端点都无法满足这些条件。

## PHOENIX Equipo IA（受监督的工作区，需主动启用）

编辑器的模型菜单根层包含独立的 **Equipo IA · AI Team** 项，打开 `/phoenix-team.html`。页面只在内存中保存项目记录供人工复制或导出。当前 Host 模型保持原样。该页面不发起网络调用、不持有 MCP 权限或 Cookie，也不自动操作浏览器或订阅。SQLite 审批和 STOP 由本机 Tk 操作员执行。浏览器中的草稿仅是记录，工作区仍由用户监督。

Windows 上可用 `tools/phoenix-auth-bridge/setup-team.ps1` 预览依赖。`-Apply` 创建本机虚拟环境并安装桥接依赖。`-RegisterGemini` 主动注册 MCP 服务并备份设置，`-InstallClients` 明确允许从 npm 安装缺失的官方 Codex 和 Gemini CLI。登录官方 CLI 和 Windows 操作验收仍需人工完成。

**发布说明：** 此菜单项打开工作区。持久化的操作员控制必须经过身份验证。只有在受验证的 Host 控制和官方 CLI 集成均完成并验证后，才可以将其描述为自主协作或自动传递模型消息。

## 公开下载与账户隔离

PHOENIX 是公开的多用户应用。默认参与者标识为 `user`，每位用户各自在官方 CLI 登录。发行包、初始配置和日志均不得包含发行者的账户、API 密钥、OAuth 刷新令牌、凭据文件或 Windows 用户目录路径。`PHOENIX_BRIDGE_HOME` 默认位于当前系统账户的用户目录，用于存放本机 SQLite 状态。该目录应排除在版本控制和发行产物之外。

原版内存实现 `guard.mjs` 中的 `local-operator` 只是测试或演示标签。特权调用由本机 Python 和 SQLite 操作员执行。若通过网络暴露，必须使用与会话绑定的授权。v1 消息发送者字段使用 `user`。带有旧标签的本机会话应以只读方式导出并重新开始，避免静默改写或混合不同安装的数据。STOP 默认生效，直到用户明确恢复运行。

这份源码审查未覆盖完整 Git 历史、CI 产物、公开二进制或本机用户目录。如果发现实际凭据曾被提交，应在签发方撤销并轮换，检查历史暴露范围，并从发行产物中清除。删除当前版本中的凭据无法消除历史暴露。
