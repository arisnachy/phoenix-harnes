# 自适应本地推理

[English](phoenix-local-adaptive-acceleration.md) | 中文

## 托管引擎

在 Windows x64 上，PHOENIX 可以准备固定版本的 CUDA 12.4 或 Vulkan 构建并探测实际设备。OpenVINO 是实验性选项，通过 `PHOENIX_LOCAL_ACCELERATION=openvino` 启用。将该变量设置为 `cpu` 可禁用加速。CUDA 库单独验证和安装。启动失败时回退到 CPU，不替换模型权重。基于 RAM 的上下文估算在所选模型上保持固定；它不是 VRAM 或精确 KV 用量的测量。NVIDIA 启动温度检查不是持续温控器。

## 外部引擎

使用正在运行的环回端点和准确的已安装模型 ID。以下命令发现模型或生成经过工具测试的提供商配置，不自动应用配置。

    node scripts/phoenix-local-profile.mjs strata http://127.0.0.1:8080/v1
    node scripts/phoenix-local-profile.mjs localai http://127.0.0.1:8081/v1 EXACT_MODEL_ID 16384 2048

必要时设置 STRATA_LOCAL_API_KEY 或 LOCALAI_LOCAL_API_KEY。提供实际上下文和输出限制，而非理论容量。

在 Windows 上，显式安装固定版本的 LocalAI 可执行文件：

    powershell -File scripts/phoenix-localai-install.ps1

安装器验证官方 SHA-256 和大小，不启动服务、不安装模型权重，也不替换现有版本。Local Studio 的 Strata 模型库提供托管安装入口。

## 测量与缓存

    node scripts/phoenix-local-benchmark.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node scripts/phoenix-local-calibrate.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node --test scripts/phoenix-local-benchmark.test.mjs scripts/phoenix-local-profile.test.mjs scripts/phoenix-local-calibrate.test.mjs

校准命令仅将合成基准指标保存在私有本地目录中，不提交真实用户内容，也不执行真实工具。不自动选择后端。内存提示缓存已启用。在会话隔离和删除得到验证之前，禁用持久化会话 KV 快照。

## 推测解码与恢复

DFlash 默认自动选择明确支持的托管目标。首个组合是 Qwen3.5-4B Q4_K_M 与固定版本的 Q4_0 草稿（368 MB）。草稿通过 SHA-256 验证，仅在预计 RAM 和磁盘空间充足时才可在本地启动时下载，网络期限为 30 秒。准备或启动失败时回退到普通推理。不根据模型名称猜测未知目标或外部引擎的兼容性。设置 PHOENIX_LOCAL_SPECULATION=off 禁用，或 =ngram 使用无草稿推测解码。仍可通过 =dflash 和 PHOENIX_LOCAL_DFLASH_TARGET、 PHOENIX_LOCAL_DFLASH_DRAFT、PHOENIX_LOCAL_DFLASH_SHA256 显式配置手动草稿。不保证加速。

终端压缩保留有界的原始诊断行并保留原始事件。流式背压受到限制；绝不自动重放外部工具操作。完整工具副作用协调、LLMLingua-2、 RTK 二进制集成、LocalAI 多模态接入、基于 VRAM 的上下文调优及持续温控仍未验证或实现。实际 Windows 硬件和质量基准测试仍是发布门槛。

## 测量本地推理

基准测试保留合成工具往返测试，并为短、长流式对话重复采样，包括首个可见令牌的延迟。只有端点提供后端计时时，才报告引擎解码吞吐量。比较直接调用 Strata 与使用 PHOENIX 代理时，应采用相同的提示、权重、上下文、输出预算、温度、硬件和引擎。冷启动与重复请求应分别记录。单个配置的结果仅适用于相应环境。

对于已经启动的托管 Strata 模型，PHOENIX Local 代理接受 `/v1/phoenix-local/strata/status` 的 GET 请求和 `/v1/phoenix-local/strata/benchmark` 的显式 POST 请求。两个路由都需要内置环回提供商授权，不会选择、安装或启动模型。基准测试会执行推理，并与对话共享准入。官方 Strata 引擎负责将在支持的设备上放置权重和 KV 缓存。 PHOENIX 在同一轮请求期间保持这些设置。

本地推理队列限制同时执行的请求和等待时长。模型启动保留后端的兼容性和内存保护检查。该队列覆盖 PHOENIX Local 代理。引擎的外部客户端以及独立的媒体进程各自管理资源。

## 本地能力测试

    node scripts/phoenix-local-benchmark.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID --capabilities

此显式、顺序执行的合成冒烟测试检查算术、严格结构化输出、更新后上下文检索、代码追踪和不确定性。分别报告通过、失败和不可用，并给出确定性辅助建议。不执行生成的代码，也不修改路由或模型设置。不发送工作区或用户内容，不保留原始答案，拒绝非回环端点和重定向。五个测试不能证明模型的通用智能。

## 文档上下文基准测试

在 Phoenix Local 中选定一个已安装的 Ollama 模型，然后从检出目录的根目录运行基准测试。使用环回元数据中显示的 Phoenix Local 模型 ID，例如 `qwen3.5-2b-ollama-q4-k-m`。

    node scripts/phoenix-local-context-benchmark.mjs http://127.0.0.1:17842/v1 qwen3.5-2b-ollama-q4-k-m

JSON 报告包含物理窗口、逻辑目标、源文档覆盖范围、三个合成代码的精确召回、耗时与推理用量总计。覆盖或召回失败时，命令以状态码 1 退出。通过仅代表所测配置下的这一试例。认证物理窗口需要按各候选窗口的大小单独测试。

本地文档路由接受 `x-phoenix-local-checkpoint`，值为客户端生成并编码为小写十六进制的 32 字节随机密钥。重启后发送 `sourceSha256`（原始 UTF-8 文本的 SHA-256）、相同的 `question` 和密钥。PHOENIX 验证日志，并在 Ollama 模型制品、运行时版本和物理窗口一致时从首个未提交区间继续。请妥善保管密钥。本地应用数据目录保存加密的源文本块、分页证据和检查点。

在 Windows 上，可在实验期间运行只读采样程序，记录物理 RAM、已提交内存、页面文件、SSD、磁盘活动和推理及 Node 进程的工作集与私有字节。`nvidia-smi` 可用时，报告包含实时 NVIDIA 显存。根据采样时间比较负载和资源压力。

    powershell -NoProfile -File scripts/phoenix-local-memory-observe.ps1 -Samples 30 -IntervalSeconds 5
