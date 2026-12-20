# Agent Note: 使用本地 WAV 引导 MiniMax 语音

Status: implemented

[English](2026-12-20-minimax-guided-wav.md) | 中文

## Problem

MiniMax 渲染镜头后替换音轨，无法让已经渲染的嘴部动作跟随新音轨。

## Decision

用户明确指定的本地 PCM WAV 是一项可选输入，适用于五至十五秒的单个 MiniMax H3 混合模型镜头。经过验证的工作进程以静音将音轨补齐至帧网格，从第零帧起为 MiniMax 提供条件，并导出同一音轨。未指定引导音轨的请求沿用现有流程。

## Alternatives considered

生成后替换语音可以保留准确的台词，但不能驱动嘴部动作。另一个唇形同步模型会增加依赖、GPU 处理步骤，并改变输出质量特征。

## Consequences

输入限于用户明确指定的活动工作区根目录内的 WAV 文件。如果会截断语音，则拒绝该音轨。导出的音轨由输入决定，但逐音节的可见同步取决于模型。应该验证工作流、取消行为和渲染结果，而不应保证完美同步。
