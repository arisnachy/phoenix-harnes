# Strata 实时模型库（首期交付）

[English](phoenix-strata-live-library.md) | 中文

PHOENIX 读取 Strata 官方本地 MCP 的 `strata_models` 返回结果，而不是使用硬编码的模型列表。以 Strata 自身签名的订阅源和缓存为准。上游 Control 刷新后，待 PHOENIX 的五分钟缓存到期，模型库便会显示新变体。如果刷新失败，则使用进程内最近一次快照，并明确标记为已过期。

将 Host 环境中的 `PHOENIX_STRATA_SOURCE` 设为官方已安装的 Control 或源码检出目录的绝对路径，该目录（或其父路径）包含 setup.py 和 tools/strata_mcp.py。可选择将 `PHOENIX_STRATA_PYTHON` 设为 Python 3.10 或更高版本可执行文件的绝对路径。系统会探测常见的检出位置。PHOENIX 不执行下载的 Python 代码，也不返回凭据。Strata 可能需要通过官方更新流程刷新其签名订阅源缓存。

此阶段只提供只读模型库。它不会将 Strata 模型映射为 Ollama 安装 ID，也不会根据目录条目断言兼容性。发现打包版 Control、验证安装与更新全流程、持久化缓存、安装和启动或停止模型、注册提供方以及在真实硬件上运行推理，仍是发布前需要完成的检查。

上游：https://github.com/Niko1221/Strata/blob/v0.2.23/docs/MCP_SERVER.md

## 托管 Terminal 的维护

Strata 标签页提供显式的安装、检查更新和执行更新操作。Terminal 的初始化固定使用官方 v0.2.23 安装程序的 SHA-256 和文件大小，采用 Terminal 自身的签名组件校验，且不修改 PATH。系统使用已安装 Terminal 自带的专用 Python 来发现 Terminal。距上次检查超过六小时后，浏览模型库时会检查签名订阅源；可设置 PHOENIX_STRATA_AUTO_UPDATE=1 来应用官方更新，但不会使用 --stop-model 或 --force。如果本地 Control 不可用，私有持久化目录缓存会被标记为已过期；缓存中的兼容性和安装状态不能作为权威依据。运行中的 Host 会合并并发操作，不会重复执行同一操作。这里不承诺自动注册推理或管理模型的全生命周期。

## 激活已安装的模型

本地选择器通过实时调用 `strata_models` 和 `strata_status` 发现已安装的具体 Strata 变体，只接受已就绪、通过环回地址连接、无需密钥、满足适配要求且已知有效上下文容量的配置，并通过官方 MCP 的 `strata_start` 在专用环回端口启动所选变体。只有对应进程报告模型已加载且上下文容量未变时，输入区的模型标签才显示“⚡ Strata”；本地 OpenAI 代理把聊天补全请求路由到该进程。系统不会自动替换为 Ollama 或 GGUF 模型文件，不会强制停止，也不会回退到云端。下载新权重、接入需身份验证的外部配置、全面校准工具与视觉能力及验证 Windows 推理均是独立的发布前检查。系统会自动发现已有安装配置；安装新权重仍使用 Strata 官方安装流程。

## 自动准备

进入 Strata 模型库时，如果缺少 Terminal，系统会初始化所固定版本的官方 Terminal。除非设置 PHOENIX_STRATA_AUTO_UPDATE=0，否则官方维护流程默认应用可用更新。在模型库中确认时，仅授权所选的确切变体；安装流程会确定官方模型家族与模型的组合，检查实时适配情况与官方的磁盘和上下文方案，执行可恢复的原生安装任务，注册完成的配置，并在启用本地推理时启动该配置。托管安装进行期间或存在常驻 Strata 服务器时，会推迟维护。不会强制停止正在处理的请求。需要身份验证的外部配置、完整的能力校准和真实硬件验证仍待完成。
