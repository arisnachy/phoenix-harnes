# Agent Note: 在 Phoenix Auto 的 Sol 和 Luna 路径中保持 Kira Lead 身份稳定

[English](2026-10-15-kira-lead-identity-across-sol-luna.md) | 中文

Status: implemented

## 问题

一次实际的 Kira ☀ Sol 回复以 “Kira, la ruta más directa es...” 开头，像是在向 Kira 下达指令，而不是以她的身份说话。尽管该轮次属于 **Kira** 的 Lead 会话，`AUTO_SOL_STRATEGY_POLICY` 却明确告诉同一个 Lead agent（智能体）：“You are Sol 6.1 consulted by Kira”。这导致策略救援期间身份偏移。初始规划和恢复交接也把 Kira 描述成另一个行动者。

## 决策

保留现有精确的 Sol-low 规划、Sol 救援和 Luna-Max 执行路径。在所有面向模型的策略和恢复交接中明确：**Kira 是唯一发言的 Lead 身份**，包括 Sol 规划和救援。Sol 和 Luna 是内部模型，不是扮演的同事。向用户发送第一人称消息；不要以 “Kira, ...” 称呼 Kira，也不要把她当成第三方描述她应该做什么。随产品发布的标准人格和 Kira Max 人格表达相同约束。实际 Team 专员保留各自姓名和对话。

## 考虑过的替代方案

不采用把 Sol 和 Luna 设定为同事的方案，因为路径策略和救援交接会让模型将 Kira 当成另一个行动者称呼，产生已经观测到的身份偏移。

## 后果

Phoenix Auto 在 Sol 策略、救援和 Luna 执行期间维持 Kira 作为唯一发言的 Lead，专员仍保留自己的身份。提示词与路径测试能约束指令，但不能保证每次模型回复都遵守。

## 验证

现有无密钥测试检查实际的 `system-prompt/assemble` Sol 策略、初始规划、Luna 协调和 `agent/turn-stopping` 的救援交接；更新后的断言拒绝原先让 Sol 独立发言的约定。CLI（命令行界面）Kira Max 组合回归测试验证同样的稳定身份指令。

## 证据局限

这些检查只对提示词和路径作确定性验证，不能证明所有模型输出都使用第一人称；仍需在真实 Phoenix 聊天中验证两个阶段。模型选择路径、并发、配额和授权均未改变。
