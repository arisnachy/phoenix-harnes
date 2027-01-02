# `@phoenix-ai/dsh-tool-living`

[English](README.md) | 中文

Universal Living Creations 的模型侧 consumer。它安装一条与领域无关、fail-soft 的策略，并通过 `ctx.living` 提供注册、连接器生成、检查、列出、读取、操作、验证以及显式遗忘创建物的工具。

## PHOENIX Adaptive OS · 环境感知与授权

Windows Native 清单扩展现有系统检查，检测本地 WinApp CLI、ODR、Foundry、OCR 和转录命令，并对 UI Automation、App Actions、Windows OCR 与 Windows ML API 进行探测。该清单不需要额外订阅、下载、云调用或费用。缺失的证据标记为未检查；检测到 API 不代表具有权限或可以成功调用。Microsoft Copilot 仅支持手动操作。这里尚未实现 Agent Launchers 注册，因为它需要包标识和已注册的关联 App Action。对已安装的本地工具，应使用现有授权 shell，而不是未经批准的执行路径。

此集成提供 Kira 可应用户请求使用的工具；观察环境本身并不授予权限：

- `system_environment_inspect`：识别当前 Host、体系结构和操作系统版本、CPU、核心数、RAM、报告的 GPU、设备形态（台式机/笔记本）及有限的一组 Windows 命令和应用是否存在。不提取路径、序列号、计算机名称、用户身份、进程或凭据。GPU 限制标记为“未验证”。
- `system_runtime_inspect`：仅列出 Host 实际注册的工具名称，以及非临床 Living 连接器的有限元数据。不包含令牌、完整资源、患者或密码。注册并不意味着已授权。
- `system_app_search`：按明确且已验证的查询词搜索开始菜单的应用名称（最多 16 个结果），不枚举所有已安装软件，也不运行程序。
- `phoenix_desktop_presence`：在 Windows 查询 PHOENIX 自身的本地标签页记录。返回最近 90 秒的视图、主视图、重复视图和浏览器系列。不读取其他页面或关闭标签页。无法得知实际物理窗口或挂起标签页的精确总数；记录不可用时会明确说明。
- `adaptive_app_action_plan`：检查非临床操作是否存在且已连接；不产生变更。
- `adaptive_app_execute_approved`：检查连接器与操作，在 ASK 展示具体参数，要求一次人类答复，之后重新验证连接器，并仅执行该操作。缺少 ASK 提供程序、过期、取消或临床路径均会拒绝。不自动重试结果不确定的操作。
- `living_act`（兼容路径）：重定向到相同的逐操作同意机制；不存在无需批准的 Living 执行路径。

对于通用应用，配置为调用 API、聊天或 AI 的输入仅打开明确的审核环节并准备聊天草稿。不发送临床值，也不从 DOM 向连接器授予权限。表单及其 schema 与 `/health` 的临床数据保持分离。

### Windows supervisor 恢复（自愿安装）

`scripts/phoenix-windows-supervisor.mjs` 已经负责 Host 并管理其重启。额外的守护程序仅用于 **该 supervisor 本身也消失** 的情况。它在启动实例之前，通过 CIM 检查 PID 身份以及受保护的 Git heartbeat；绝不终止进程，并在多次启动失败后停止重试。自动安装不属于 PHOENIX 的功能。

在仓库目录的 PowerShell 5.1 中：

```powershell
# Ver si el guardián está instalado
powershell -NoProfile -File .\scripts\phoenix-windows-guardian-task.ps1 -Status

# Instalación voluntaria en tareas programadas (sin privilegios elevados)
powershell -NoProfile -File .\scripts\phoenix-windows-guardian-task.ps1 -Install

# Desactivar y retirar la tarea persistente
powershell -NoProfile -File .\scripts\phoenix-windows-guardian-task.ps1 -Uninstall
```

守护程序只能在安装该任务的人员所拥有的 Windows 会话中运行。它不验证操作系统崩溃恢复，也不能替代数据备份。Host 重启保留现有的单实例规则、本地变更保护及最后正确的运行时。

### 合并前检查

`pnpm run test:adaptive:all`、Host 和客户端 typecheck、Windows gates、CI 及公开分发扫描。上述检查未通过之前，工作保持在 `main` 和 `stable` 之外。

## Model Experience

### Universal creation policy

#### What the model sees

用户要求的交付物始终是主要 mission。Phoenix connectivity 只有在用户明确要求、已对该创建物选择加入，或连接器本身是所请求功能所必需时才启用。模型不能仅因为创建了制品就注册或安装 connector；当连接有价值而偏好未知时，只询问一次。connector setup 最多进行两次有界 connect/repair 尝试，并占用大约十秒前台时间，随后 fail-soft：保留任何离线 manifest、报告降级，并继续所有独立任务。用户要求跳过或在没有 connector 的情况下完成时，本轮立即停止 connector 工作。

#### Token effect

一条有界且与领域无关的策略替代各领域专用创建指令。插件激活期间成本固定，不随已记住创建物数量增长。

#### KV Cache effect

只要插件版本和注册 scope 不变，策略文本保持前缀稳定。创建物专属状态通过工具查询，不会追加到每一次请求。

### Living tools

#### What the model sees

模型获得用于注册、检查、列出、读取、操作、验证、获取 connector kit 和显式遗忘创建物的 schema。`living_verify_creation` 只在 Phoenix connectivity 是明确验收条件时使用，而不是通用完成 gate。使用 connector 时，只暴露最小有意义的 state/actions/events，保持 telemetry 有界，并保留足够 manifest resources 以便之后重连，同时绝不暴露或提交 bearer token。后台 agent 始终是可选的，并需要用户批准；connectivity 本身绝不意味着后台 worker。

#### Token effect

可见工具集合不变时 schema 成本固定。manifest、telemetry 和错误仅在模型调用对应检查、读取或验证工具时进入上下文。

#### KV Cache effect

只要可见性和定义不变，schema 保持缓存稳定。单个创建物更新只影响历史尾部的工具结果，不重写可复用 prompt 前缀。

## Known Limitations and Deferred Work

- 生成的 connector kit 有意保持轻量并以 owner-local 为目标。公共浏览器 bundle 绝不能包含 bearer token；面向浏览器的产品应把 Phoenix connector 放在服务端进程/sidecar 中，或使用其他安全 provider 实现。

### 按需环境感知

来源选择仅提供相关工具，不执行它们，不授予任何权限，也不会在普通问候时强制收集清单。只有用户在当前运行的根代理中明确请求 Host 硬件信息时，才执行详细检查；它继承所有环境检查限制，不扩大陪伴代理或自主任务的权限。为评估物理 Host 的兼容性，`system_hardware_inspect` 通过有界 Windows CIM 查询 OEM 制造商和型号、主板、BIOS、DIMM、内存类型、原始 Speed 报告值（不推断单位或含义）、CIM 文档注明以 MHz 表示的 ConfiguredClockSpeed，以及报告的插槽。观测包含范围、来源、时间、有效期（30 秒）、权限依据及不完整/未知状态。只有系统内存阵列明确无歧义，模块清单完整、容量为正且位置标识唯一时，才确认模块总数、已安装容量、已占用及空闲插槽。不得臆测 OEM 上限和通道；SMBIOS MaxCapacityEx 仅为固件证据 ([Win32_PhysicalMemoryArray](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-physicalmemoryarray))。确认兼容性还需要 OEM 规格及零件数据。不查询序列号、凭据或计算机名称。

同一选择机制对于明确请求城市或来源的场景复用 `phoenix_reality_now`，区分物理 Host 和远程客户端，保留其权限和有效期，不另行实现地理定位。网络和设备仍由现有细粒度授权工具管理。观测架构可扩展，并不意味着持续盘点家中、城市或全球环境。

轻量测试：`node --experimental-strip-types --test packages/core/tools/tests/environment-awareness.test.ts`。
