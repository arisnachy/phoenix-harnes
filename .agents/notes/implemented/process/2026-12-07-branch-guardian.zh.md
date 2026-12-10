# Agent Note: 强制 MAIN 与 STABLE 的树一致性

Status: implemented

[English](2026-12-07-branch-guardian.md) | 中文

## Problem

独立向 MAIN 和 STABLE 合并功能会产生重复历史和不同的运行时代码。相同的拉取请求数量不能证明发布内容一致。

## Decision

MAIN 是集成来源。通过拉取请求将经过审查的内容提升到 STABLE，不单独修改 STABLE。提升之前，将独有修改协调到共同候选版本中。比较 Git 树标识而非提交数量。Branch Guardian 审计推送和定时运行；现有 main guard 在构建提升候选版本或发布 STABLE 推送前检查实际树内容。不一致时停止。保留现有审查、CI 和发布控制。

## Alternatives considered

强制推送、独立挑选提交或关闭失败检查可能掩盖修改丢失或行为分歧。普通拉取请求 API 不提供双分支原子合并。因此守卫检测暂时分歧，不重写受保护引用。

## Consequences

MAIN 合并可以暂时先于等待 CI 的 STABLE 提升。检查守卫失败并使用提升拉取请求，不绕过检查。提交标识可以不同而树内容相同。STABLE 分支保护应要求现有 main guard。守卫本身只读，不授予合并权限。
