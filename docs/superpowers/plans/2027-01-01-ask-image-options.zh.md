# Ask Studio 图像选项预览实施计划

[English](2027-01-01-ask-image-options.md) | 中文

> 必须依照测试驱动逐层实施；#2902 发布未完成时，不开始第二次发布。

**目标：** 在提问选项中显示真实、已授权的栅格缩略图，保留现有决定协议。

**架构：** UserQuestionService 承担授权验证。图像 ID 必须存在于调用者实时、可见且已完成的会话表面；Web 客户端利用现有会话绑定及附件 RPC 读取限定字节。不增加媒体路由或模型提供的内容。
**规范：** docs/superpowers/specs/2027-01-01-ask-image-options.md

## 全局约束

准确 SHA-256 ID，PNG/JPEG/WebP，每张最多 2 MiB、每边 2048、4M 像素；每次最多六个图像选项（含重复引用）/12 MiB。禁止跨会话 ID、路径/URL/原始字节、敏感自动同意，不使用 GPU、模型推理或云写入。原标签及答案稳定，未实测不得声称原生 Android 已支持。

## 审查重点

- 无效 ID/形状、未知字段、URL/SVG/超限：拒绝。
- 其他、隐藏、被替换事件或内部注入：拒绝。
- 已完成工具结果失败：拒绝。
- 绑定缺失、载体失效或延迟到达：无泄漏，文本回退，释放 object URL。
- 人工、敏感提问和定时策略保持不变。

## 任务

1. 主机授权、Schema、模型发现。真实 Agent、Session 测试覆盖成功、拒绝、错误来源、无效元数据及限制。新增有界图像类型、校验器及 service 入口，使用 surface.nodes/events 查找成功、可见的用户或工具图像，提供方调用前拒绝非法引用。新增 ask tool schema，并仅在 for_question:true 时从 read_image 封套返回现有 ID。运行服务、工具、读取测试。
2. 原生 Web 预览。组件测试有效 blob、加载/回退、答案标签、清理及会话过期。利用 SessionFace.readAttachment 匹配绑定、验证引用及数据、管理 URL 生命周期，扩展视觉组件、紧凑 CSS 及本地化。运行 UI 和运行时测试。
3. 验证 Host/Client 类型、目录、语言配对、lint，使用合成栅格和真实 Chromium 隔离测试，禁止私有数据、外部写入或 GPU。仅在 #2902 已抵达 MAIN/STABLE/真实 Desktop 后发布。原生 Android 单列后续。

4. 兼容及视觉质量：添加只用于传输的可选 imagePreview，使严格的旧版解析器在首次推送及重连时保留标签。验证旧版解析、正常答案流程、非法引用与真实 Chromium 布局；浏览器验证前编译主机及客户端插件库。
