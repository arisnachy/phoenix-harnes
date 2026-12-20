# Agent Note: Skydive 在后台模式保留前台窗口

Status: implemented

[English](2026-12-20-skydive-preserve-foreground.md) | 中文

## 决策

当 PHX_NO_ACTIVATE 为 1 时，Windows 驱动仍会解析获准操作的目标，但会报告跳过激活，不恢复最小化窗口，也不调用前台切换接口。没有设置此标志的显式聚焦仍会恢复并验证目标。输入保护仍会拒绝前台窗口不匹配的情况，不会把输入转发到其他窗口。

## 验证

原生 PowerShell 驱动应成功编译，回归测试确认保护逻辑位于 SW_RESTORE 之前。将已验证的 MAIN 树推广到 STABLE，不向 STABLE 独立应用焦点补丁。
