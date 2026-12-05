# Agent Note: OpenRouter 上的 Nemotron 3 Nano 输入上下文被低估

Status: implemented

[English](2026-10-22-openrouter-nemotron-context-metadata.md) | 中文

## 问题

Phoenix 拒绝了发往 `nvidia/nemotron-3-nano-30b-a3b` 的请求，因为为安全余量和输出各预留 4,096 个 token 之后，计算得到的安全输入预算是 122,880 个 token。因此解析出的模型 `contextWindow` 为 131,072，而待发送输入估算为 187,208 个 token。

## 决策

OpenRouter 的公开模型页面为这一确切路径记录了 262,144 个 token 的上下文窗口：https://openrouter.ai/nvidia/nemotron-3-nano-30b-a3b

当官方 OpenRouter 端点继承的目录容量过期时，恢复文档所记录的上下文容量。这样有效安全预算变为 253,952 个 token，该请求的 187,208 个 token 可以获准发送。

绝不提高用户显式设置的模型上下文值，也不提高实际容量可能较低的私有网关容量。不要隐蔽实际的 CONTEXT_WINDOW_EXCEEDED 失败；保留仅针对请求的目录或工具裁剪，以及持久压缩（compaction）恢复路径。模型或提供方的上游端点可能执行比公开目录更严格的限制。它们仍是真实、可恢复的上下文错误或阻断，不代表可以捏造成功。

## 考虑过的替代方案

不提高用户显式设置的上下文值，也不假定私有网关与公开目录一致，因为这两种做法都可能超出实际路径容量。不屏蔽上下文窗口错误，因为上游路径可能施加更严格的限制。

## 后果

当官方路径元数据过期时，请求可以使用 OpenRouter 文档记录的上下文容量；显式覆盖、私有网关和真实溢出仍遵守原有的限制及恢复路径。

## 验证

目录测试验证官方路径修正、非 OpenRouter 路径隔离、显式覆盖优先，以及示例中的 187,208 token 请求。上下文裁剪测试确认当所选路径无法容纳输入时，原始用户内容仍保持完整。
