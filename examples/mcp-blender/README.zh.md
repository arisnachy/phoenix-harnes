# PHOENIX 的 Blender Lab MCP

[English](README.md) | 中文

这是 PHOENIX 内置的 **Blender Foundation 官方 Blender Lab MCP 服务器**集成。它不使用那个同样名为 `blender-mcp`、但与 Blender Lab 无关的第三方 PyPI 包。

## Requirements

- Blender **5.1 或更高版本**。
- 已从 Blender Lab 安装 MCP add-on，并在 Blender 中启用。
- 当 add-on 需要时，启用 Blender Online Access。
- PHOENIX 进程能够使用 `uv`/`uvx`。

Blender add-on 通常监听 `localhost:9876`。PHOENIX overlay 通过 stdio 启动 MCP 进程，并将其指向这个本地 Blender bridge。

## Start PHOENIX with Blender MCP

通过 PHOENIX 现有的 launcher patch seam 加载随附 overlay：

```sh
dsh --profile web --patch examples/mcp-blender/blender-lab.cordis.yml
```

对于 headless PHOENIX，使用同一个 patch 和 headless profile：

```sh
dsh --profile headless --patch examples/mcp-blender/blender-lab.cordis.yml
```

首次启动可能需要 clone/build 固定版本的 Blender Lab server。因此 overlay 提供 120 秒启动预算；即使 Blender 本身暂时不可用，PHOENIX 仍会继续启动，MCP client 会使用有界 backoff 重试。

连接成功后，工具会通过标准 PHOENIX MCP namespace 发布为：

```text
mcp__blender__<tool-name>
```

## Version and source pin

PHOENIX 启动：

```sh
uvx --from "git+https://projects.blender.org/lab/blender_mcp.git@v1.0.2#subdirectory=mcp" blender-mcp
```

显式使用 Blender Lab Git URL 是有意为之。**不要**简化成 `uvx blender-mcp`；该名称还对应另一个第三方项目，可能会把错误的 server 与 Blender Lab add-on 配对。

## Optional overrides

PHOENIX 在启动前接受这些环境变量：

- `PHOENIX_BLENDER_MCP_HOST` — 默认 `localhost`。
- `PHOENIX_BLENDER_MCP_PORT` — 默认 `9876`。
- `PHOENIX_BLENDER_MCP_COMMAND` — 默认 `uvx`；如果 GUI 启动时无法解析 PATH，可设置为 `uvx` 的绝对路径。
- `PHOENIX_BLENDER_MCP_ARGS` — JSON 数组，用于替换默认 `uvx` 参数，适用于受控升级或本地镜像。

示例：

```sh
PHOENIX_BLENDER_MCP_HOST=localhost \
PHOENIX_BLENDER_MCP_PORT=9876 \
dsh --profile web --patch examples/mcp-blender/blender-lab.cordis.yml
```

## Security boundary

Blender Lab 明确警告，此 MCP 集成可以在 Blender 内执行由 LLM 生成且没有 guard 的 Python。应把 Blender 视为高影响执行表面：使用有备份的测试场景，不要在 Blender host 中放置敏感数据；处理不受信任的任务时，优先使用隔离 workstation 或 VM。

官方项目页面：https://www.blender.org/lab/mcp-server/

## PHOENIX 更新后的 Blender 恢复步骤（Windows）

1. 打开 **设置 → 连接器 → Blender Lab · 3D real**。连接器会分别检查 Blender、`uvx` 和监听 `localhost:9876` 的扩展桥接服务。
2. 如果检测到 Blender，但桥接服务未监听，先在 **Edit → Preferences → System → Network** 启用 **Allow Online Access**。然后在 **Edit → Preferences → Add-ons → MCP** 启用扩展，选择 **Start MCP Bridge Server**，或者启用可选的 **Auto Start**。官方问题 #45 记录了关闭在线访问时桥接服务可能无法绑定端口，且不会报告错误。
3. 如果检测到 `uvx`，但 PHOENIX 重启后连接失败，请在设置中选择 **Reconnect** 或 **Repair**。即使桌面进程继承了旧的 PATH，PHOENIX 在 Windows 上也会检查 `%USERPROFILE%\.local\bin\uvx.exe` 等已知位置。
4. 如果托管注册表中没有 Blender 连接器，请在 Blender 卡片中主动选择 **Install**。Blender Lab 可以执行模型生成的 Python，因此安装需要用户主动发起。
5. 确认连接器公布 `mcp__blender__*` 工具，再让 Kira 执行一次只读场景检查。端口监听、Blender 已安装或 MCP 子进程就绪均需结合实际的工具调用验证。

在 PHOENIX 仓库中运行本地只读诊断：

```sh
node scripts/phoenix-blender-diagnose.mjs
```

诊断过程只读取状态。PHOENIX 支持的更新会保留托管 MCP overlay 中已安装的连接器，Blender 扩展需要单独运行。

## Blender Lab MCP 的 SDK 兼容性

PHOENIX 固定使用 Blender Lab MCP **v1.0.2**，该版本把 Python MCP SDK 限制为 `mcp<2`。官方 v1.0.0 未设置该上限，解析到 SDK v2 时可能无法导入 `mcp.server.fastmcp`。

PHOENIX 会识别原有的官方 v1.0.0 托管记录并启动官方 v1.0.2，保留已安装的连接器。新的托管安装和本示例 overlay 均使用 v1.0.2。

完整连接需要以下组件：

- Blender 5.1 或更新版本，以及来自 Blender Lab 的 MCP 扩展。
- 在扩展设置中运行的 **MCP Bridge Server**。
- 能够响应 PHOENIX `tools/list` 请求的 MCP stdio 进程。

官方设置指南：https://projects.blender.org/lab/blender_mcp/wiki/Setup

Windows 上若已手动克隆官方源，可以运行 `uv --directory C:\\blender_mcp\\mcp run blender-mcp`。请使用 Blender Lab 的官方源。端口监听和命令成功启动之后，还需验证 Kira 能实际调用 Blender 工具。

如果状态仍为 **connection-failed**，请查看 Host 的 stderr，检查 `ModuleNotFoundError`、Git 错误或 MCP 握手失败。安装更新后，在 PHOENIX 中选择 **Reconnect**。

也可以独立验证 MCP 服务器握手和工具发现。该命令不会执行模型代码或编辑场景。

```powershell
node scripts/phoenix-blender-mcp-handshake.mjs
```

返回非零工具数量代表 MCP 服务器已启动、完成初始化并响应 `tools/list`。Blender 扩展的运行状态仍需单独验证。握手失败时，诊断会输出一段长度受限的 stderr。

[官方设置指南](https://projects.blender.org/lab/blender_mcp/wiki/Setup)也介绍了从本地官方仓库运行的 Windows 命令 `uv --directory C:\\blender_mcp\\mcp run blender-mcp`。该方式适用于已手动克隆的官方仓库。
