# Agent Note: 可移植的自适应可视化工作室

Status: implemented

[English](2026-11-30-portable-adaptive-visual-studio.md) | 中文

## Problem

现有工作室可以编辑布局元数据，但无法主动预览窄屏布局或导出独立原型。

## Decision

现有 AdaptiveVisualStudio 提供可搜索的组件库、可访问的组件选择、本地视口预设，并将当前 VisualBoard 导出为独立响应式 HTML。导出会转义元数据，不包含脚本或远程资源，并声明严格的内容安全策略。它是设计原型，而非已部署应用或数据导出。

## Alternatives considered

**独立应用构建器。** 这会重复现有自适应注册表和视觉命令路径。

**导出模型生成的可执行代码。** 在应用运行时准备就绪之前，这会引入执行及权限风险。

## Consequences

浏览器无需依赖项或密钥即可下载可移植原型。数据连接、业务逻辑、多屏打包和部署仍是独立能力。visual-kit 客户端测试覆盖视口选择和导出标记。
