# 预构建的生成式 UI 组件

[English](README.md) | 中文

这些文件复制自 Hema Surya 发布的 [react-generative-ui v0.4.6](https://github.com/hemasurya106/react-generative-ui)，包含预先设计的 React 组件和模式定义。保留原有版权，并按 MIT 许可证使用。这里沿用上游的 `npx react-generative-ui add`（shadcn 风格）方案，直接维护引入的源代码，保留 React 18，无须升级任何 npm 包或 Tailwind。与 Phoenix 的集成应单独适配；不得执行模型生成的代码。

可视化模板的 JSX 来自上游。此处引入源代码时刻意移除了 Zod 导入和元数据模式：Phoenix 已通过 `parseCanvasSpec` 验证所有声明式输入，且必须与不可变的 pnpm 锁文件兼容。组件属性均显式声明类型，以保留静态类型安全。
