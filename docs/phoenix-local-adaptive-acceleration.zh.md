# 自适应本地推理

[English](phoenix-local-adaptive-acceleration.md) | 中文

## 托管引擎

在 Windows x64 上，PHOENIX 可以准备固定版本的 CUDA 12.4 或 Vulkan
构建并探测实际设备。OpenVINO 是实验性选项，通过
`PHOENIX_LOCAL_ACCELERATION=openvino` 启用。将该变量设置为 `cpu`
可禁用加速。CUDA 库单独验证和安装。启动失败时回退到 CPU，不替换模型
权重。基于 RAM 的上下文估算在所选模型上保持固定；它不是 VRAM 或精确
KV 用量的测量。NVIDIA 启动温度检查不是持续温控器。

## 外部引擎

使用正在运行的环回端点和准确的已安装模型 ID。
以下命令发现模型或生成经过工具测试的提供商配置，不自动应用配置。

    node scripts/phoenix-local-profile.mjs strata http://127.0.0.1:8080/v1
    node scripts/phoenix-local-profile.mjs localai http://127.0.0.1:8081/v1 EXACT_MODEL_ID 16384 2048

必要时设置 STRATA_LOCAL_API_KEY 或 LOCALAI_LOCAL_API_KEY。
提供实际上下文和输出限制，而非理论容量。

在 Windows 上，显式安装固定版本的 LocalAI 可执行文件：

    powershell -File scripts/phoenix-localai-install.ps1

安装器验证官方 SHA-256 和大小，不启动服务、不安装模型权重，
也不替换现有版本。已检查的 Strata 标签版本没有可验证的 Windows
二进制文件；请按照其上游说明安装。

## 测量与缓存

    node scripts/phoenix-local-benchmark.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node scripts/phoenix-local-calibrate.mjs http://127.0.0.1:8080/v1 EXACT_MODEL_ID
    node --test scripts/phoenix-local-benchmark.test.mjs scripts/phoenix-local-profile.test.mjs scripts/phoenix-local-calibrate.test.mjs

校准命令仅将合成基准指标保存在私有本地目录中，不提交真实用户内容，
也不执行真实工具。不自动选择后端。内存提示缓存已启用。在会话隔离和
删除得到验证之前，禁用持久化会话 KV 快照。

## 推测解码与恢复

DFlash 默认自动选择明确支持的托管目标。首个组合是
Qwen3.5-4B Q4_K_M 与固定版本的 Q4_0 草稿（368 MB）。
草稿通过 SHA-256 验证，仅在预计 RAM 和磁盘空间充足时才可在
本地启动时下载，网络期限为 30 秒。准备或启动失败时回退到普通推理。
不根据模型名称猜测未知目标或外部引擎的兼容性。
设置 PHOENIX_LOCAL_SPECULATION=off 禁用，或 =ngram 使用无草稿
推测解码。仍可通过 =dflash 和 PHOENIX_LOCAL_DFLASH_TARGET、
PHOENIX_LOCAL_DFLASH_DRAFT、PHOENIX_LOCAL_DFLASH_SHA256
显式配置手动草稿。不保证加速。

终端压缩保留有界的原始诊断行并保留原始事件。流式背压受到限制；
绝不自动重放外部工具操作。完整工具副作用协调、LLMLingua-2、
RTK 二进制集成、Strata 自动安装、LocalAI 多模态接入、基于 VRAM
的上下文调优及持续温控仍未验证或实现。实际 Windows 硬件和
质量基准测试仍是发布门槛。
