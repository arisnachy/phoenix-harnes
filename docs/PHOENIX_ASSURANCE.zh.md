# PHOENIX 运行质量验证

[English](PHOENIX_ASSURANCE.md) | 中文

这些命令会实际运行 PHOENIX 已有工具；仅安装软件包并不构成质量验证结果。命令报告子进程的真实结果，不会把缺少浏览器、缺少 API 或测试失败算成成功。

## 命令

先运行 `pnpm install --frozen-lockfile`。浏览器和性能配置还需要使用 `pnpm --filter @phoenix-ai/dsh-web-frontend exec playwright install chromium` 安装 Chromium。

| 命令 | 实际检查 | 前提条件 |
| --- | --- | --- |
| `pnpm run quality:doctor` | 检测已安装的 Vitest 和 Playwright 可执行文件 | 已安装工作区依赖 |
| `pnpm run quality:quick` | 初步决策、skill（技能）意图和 Markdown 回归测试 | 已安装工作区依赖 |
| `pnpm run quality:agents` | agent（智能体）质量、路由意图及实际文件交付的回归测试 | 已安装工作区依赖 |
| `pnpm run quality:types` | 实际构建 Host 和 Client 的 TypeScript 并检查 Typert 契约 | 已安装工作区依赖 |
| `pnpm run quality:architecture` | 软件包不变量、依赖边界及 Knip | 已安装工作区依赖 |
| `pnpm run quality:security` | 许可证校验和生产依赖的 `pnpm audit` | 审计所需的注册表访问权限 |
| `pnpm run quality:browser` | 完整构建库和浏览器产物，随后进行真实的 Playwright 产物 e2e 测试 | Chromium |
| `pnpm run quality:performance` | 完整构建库和浏览器产物，随后运行现有性能套件 | Chromium |
| `pnpm run quality:full` | 上述全部检查，并复用库和浏览器构建产物 | Chromium 和注册表访问权限 |
| `pnpm run test:assurance` | 质量运行器本身的单元测试 | Node.js |

运行前可用 `pnpm run quality:plan` 查看确切步骤。完整配置需要手动运行，且有意比快速配置消耗更多资源。所有浏览器套件复用 PHOENIX 现有的 Playwright 测试环境，不调用付费模型。这里的 agent 测试是**确定性回归测试**，并不代表已由外部评估模型质量。

## 证据和失败

报告保存在 `.cache/phoenix/assurance/<profile>-latest.json`，其中记录开始和结束时间、必需与实际执行的步骤、耗时、退出状态和失败原因。任一步骤失败即终止该配置；未执行的步骤不会标为通过。子进程输出会显示在终端中，但不会复制到 JSON 报告，以免持久化 API token 或用户数据。即使检查失败，也会写入报告，并以非零状态退出。

可选择运行 GitHub Actions 的 **PHOENIX assurance (manual)** 工作流，在托管执行器中运行相同配置并下载 JSON 证据。工作流只通过 `workflow_dispatch` 启动，不会阻止 PR 或合并。

## 范围

此集成复用已安装的软件包：Vitest、Playwright、TypeScript、Knip 以及现有许可证和架构检查工具。它明确**不会把** promptfoo、Langfuse、OpenTelemetry、Stryker、MSW 或任何未经验证的依赖添加到冻结的锁文件。这些依赖需要另外验证运行时及凭据集成，并解析其依赖；仅凭它们出现在 package.json 中就声称已启用，会造成误导。
