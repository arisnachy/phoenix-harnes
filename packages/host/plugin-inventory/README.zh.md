# @phoenix-ai/dsh-host-plugin-inventory

[English](README.md) | 中文

Phoenix Local 在空闲时或收到手动请求后校准已连接的 Ollama 模型。它按模型摘要、运行时版本和硬件指纹保存窗口分配与短推理证据。设置界面显示原生上限、实测最大分配、当前可用窗口和单独的合成工作负载结果。默认请求当前物理内存可容纳的最大实测窗口。自适应模式按当前轮次调整窗口，自定义值限制窗口上限。短时内存压力可以降低实时窗口，持久化证据仍可用于后续恢复。

聊天模型选择器独立于空闲上下文校准读取 Ollama 推理选项。选择器显示已为当前模型确认的命名级别或布尔选项。

聊天请求优先于后台上下文校准。物理内存达到系统保留量时，窗口分配探测停止。冷启动估算过于保守时，可先加载一个小窗口来测量驻留内存。如果 Ollama 未提供原生上下文上限，初始 4K 估算不是恢复上限：Host 按完整轮次所需窗口规划内存，保持系统内存保留量，并通过 /api/ps 验证所选模型的实际驻留窗口后才接受分配结果。实测分配量不作为原生架构上限发布。

用于当前 Cordis Loader 树与 PHOENIX stable 更新生命周期的 Host 诊断服务。`PluginInventoryGateway` 注册 `pluginInventory` Remote 命名空间。`pluginInventory/list` 仍是对非 group Loader 条目的只读即时投影；`pluginInventory/updateState` 暴露经过清理的仓库本地更新器状态；`pluginInventory/restartForUpdate` 只有在受信任状态恰好为 `ready` 且带有有效的已准备 target 时才接受重启请求。

ChatGPT Web 生命周期也由 Host 持有。`pluginInventory/chatGptWebState`、`pluginInventory/enableChatGptWeb` 与 `pluginInventory/disableChatGptWeb` 为本地回环浏览器桥接器提供经过清理的 ON/OFF 控制。enabled 偏好与进程所有权分开持久化：只有用户明确留下的 ON 会在 Host 启动后恢复；Settings 只有在 `/v1/models` 返回可用健康结果后才会暴露 provider 路由；浏览器凭据绝不会跨越这条 Remote 边界。

Host 还负责那些无法安全使用通用 registry 安装器的固定厂商 MCP 组合。官方 X 组合会安装无需凭据的 `https://docs.x.com/mcp`，以及 X 官方 `@xdevplatform/xurl` stdio 桥接器以连接 `https://api.x.com/mcp`。桥接器配置只保存 `X_CLIENT_ID` 与 `X_CLIENT_SECRET` 的凭据引用；实际值留在 Phoenix 凭据提供方中，并且只在启动对应 xurl 世代时注入子进程。模型只能通过需要用户批准的连接器工具激活该组合，激活动作本身不会执行任何 X 账户操作。

Loader 清单每次调用都直接读取 `ctx.loader.entries()`，跳过结构性的 group 行，并返回 Loader 条目 id、模块标识、有效启用状态与当前根 Fiber 阶段。阶段为 `pending`、`loading`、`active`、`failed` 或 `unloading`；条目没有存活的根 Fiber 时则为 `null`。Loader 仍是插件生命周期的唯一权威。受信任的 Settings 可以通过 `pluginInventory/setPluginEnabled` 修改精确的现有条目，或通过 `pluginInventory/activateAvailablePlugins` 批量尝试激活并安装预设的 MCP 组合。用户选择以原子方式保存至 `$DSH_HOME/settings/plugin-enablement.json`，在 Host 启动及重新加载条目后恢复；待解决依赖并不等于服务已就绪。这些开关不会自动批准未知 ClawHub 包、OAuth 权限或可执行程序。

更新器状态位于 checkout 的 Git 目录中，不在 `$DSH_HOME`。Host 只按 checkout 根目录缓存解析出的 Git 控制目录；根目录的 `.git` 标记身份或指针内容变化、或标记消失时会使路径查找失效，而每次快照读取都会重新读取更新器 JSON。更新器会原子地替换这个 JSON 文档，Host 也会重试短暂的读取竞争。Host 桥只接受文档规定的更新状态词汇，限制自由文本字段长度，只接受完整的 40 字符 commit id，并且绝不允许浏览器提供激活 target。重启请求会绑定到分离 stable 更新器已经写入的精确 `ready` target，随后 Host 只会在该请求持久写入后安排自身退出。Host 退出之后，激活、rollback 与重新启动都由更新器进程负责。

公开 payload 类型位于 `./types`，Typert 生成由 `./typert` 与 `./remote` 导出的 Host 和 Client Remote 产物。该服务仅供 Remote 使用，刻意不声明同进程 Cordis `Context` merge。Client 包通过显式的 [`api-remotes`](../../api/remotes/README.zh.md) 组合消费它，而不导入 Host 实现。

## 三维解剖连接器

连接器的三维解剖页面展示七项独立检测的本地能力。用户可授权 Host 安装各个组件。勾选表示检测到软件包，临床验证另行开展。Windows 安装隔离在 `%LOCALAPPDATA%\PHOENIX\anatomy`，无需读取 HealthIA 病历。

- **3D Slicer + SlicerHeart：** 使用官方 WinGet 安装程序并验证扩展。
- **MONAI + nnU-Net：** 使用独立的 Python 环境，各任务的模型权重单独管理。
- **TotalSegmentator：** 只有满足资源要求才下载开放的 `total` 模型。其他任务可能需要许可证。
- **Cornerstone3D + OHIF：** 安装 Cornerstone 库。OHIF 还需单独部署，并接入经授权的 PACS 或 DICOMweb。
- **SimVascular / openCARP：** 检测官方外部或 WSL2 二进制文件。安装和生理模型运行由用户配置。
- **Three.js + vtk.js：** 本地三维库提供实验性 GLB 查看器。体数据切割和网格验证需要额外步骤。

更新程序 `update-phoenix.ps1` 和 `pnpm phoenix` 启动准备流程，界面保持可用。单项安装限于允许的组件 ID，并需要相应的本地资源、网络和许可证。

在仓库根目录执行以下诊断命令。

```powershell
node .\\scripts\\phoenix-anatomy-auto.mjs --status
node .\\scripts\\phoenix-anatomy-auto.mjs --install-component totalsegmentator
node .\\scripts\\phoenix-anatomy-simulation.mjs doctor
Get-Content "$env:LOCALAPPDATA\\PHOENIX\\anatomy\\install.log" -Tail 50
```

Kira 提供 `health_anatomy_connectors`、`health_anatomy_status` 和 `health_anatomy_prepare(component)`。检查实际安装的软件包、输出的 GLB 文件或仿真结果，以确认操作完成。临床验证、具体研究、患者隐私与其他教学模型分别管理。

Host 通过本地 /api/tags 和 /api/show 获取 Ollama 模型并限制刷新频率。只有用户明确安装时才拉取缺失模型。删除模型需要单独确认。取消 Phoenix 关联会保留 Ollama 模型。运行上下文和输出上限取决于检测到的容量。

聊天模型选择器可以用 `installedOnly: true` 调用 `setDefaultLocalModel`。该路径在关联前验证现有 Ollama 标签，拒绝缺失的托管模型，并且无需拉取模型权重。选择在整个 Host 范围内生效。

本地客户端可向 `POST /v1/phoenix-local/virtual-context` 发送包含 `{ document, question }` 的 UTF-8 JSON。请求须使用内置提供商授权，并通过 `x-phoenix-local-model-id` 指定当前所选的 Ollama 模型。Host 使用共享的推理队列，并返回答案、原始 UTF-8 文档的 SHA-256、已处理的半开 UTF-16 区间，以及 Ollama 测得的输入和输出令牌总数。覆盖率表示已完成处理的源文档区间。[合成基准测试](../../../docs/phoenix-local-adaptive-acceleration.zh.md)单独衡量精确召回。

## 模型体验

无，因为这个仅限 Host 的诊断与更新控制服务不注册提示词、工具、消息或提供方请求。

#### KV Cache 影响

无；本包从不组装模型输入。

## 已知限制与暂缓事项

- **插件状态只表示调用当下** —— 清单不包含持久插件失败历史或订阅；只要不存在存活的根 Fiber，就会报告 `null`，而不区分原因。
- **更新进度按阶段报告** —— 更新器报告源码、依赖、构建、smoke、激活与 rollback 阶段，而不是按下载字节显示百分比。
- **重启权限有意保持狭窄** —— Web 只能请求激活更新器精确准备好的 `ready` target；任意 checkout 切换与插件修改都不属于本服务。

注册表安装只接受具体的远程端点。包含字面或百分号编码花括号的 URI 模板不会用于自动安装，可改选同一服务器条目中后续的具体端点。

本地 Ollama 管理：Host 以限速方式查询本机 /api/tags 与 /api/show，仅在明确安装时拉取缺失模型，永久删除需要独立确认。Phoenix 解绑操作不会删除 Ollama 中的模型。输入输出限制遵守检测出的运行容量。仓库不存储用户本地模型目录或私密凭据。
