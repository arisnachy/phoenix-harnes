# 代理说明：Swift Academy 前缀检查点

Status: implemented

[English](2026-12-31-academy-prefix-cache.md) | 中文

## 问题

在 Windows 的 Q4 Lite 0.1.94 和 Swift Academy 185 上，修改 23,679 个词元输入末尾的问题导致三次完整读取。释放内存后可以暂存会话，但仍缺少可复用的中间检查点。

## 决策

监督程序启动时仅迁移摘要完全匹配的旧配置。在同一目录保留 .before-prefix-cache.bak 备份。自定义配置保持不变。布局和运行时匹配的用户可以显式运行 node scripts/phoenix-academy-cache.mjs --apply。更改将在引擎下次启动时生效。不会分发权重、本机路径或配置文件内容。

## 备选方案

仅分散检查点或仅缩小分层预填充块均未实现复用。保留内存下限和模型设置。在此配置中关闭分层预填充，每 8192 个词元分布检查点并增加尾部检查点，跳过暂存不足 1024 个词元的请求。

## 影响

在本地 Strata 流式测试中，后两次请求复用了 19,730 个词元，首次可见输出耗时分别为 2.588 秒和 2.576 秒。冷启动仍耗时 11.579 秒。这些数据不代表 Desktop 延迟，也不保证其他工作负载会加速。回滚时停止 Strata，将备份复制到原配置并保留备份以阻止再次迁移。运行 node --test scripts/phoenix-academy-cache.test.mjs 检查自定义设置和回滚。
