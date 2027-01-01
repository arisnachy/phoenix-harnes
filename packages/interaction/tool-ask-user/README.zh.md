# @phoenix-ai/dsh-tool-ask-user

[English](README.md) | 中文

模型侧 `ask_user_question` 工具，基于 `ctx.userQuestions` 实现。当模型需要确认、选择结果或缺失的信息才能继续时，它可以借此向用户提出简明问题。

## 工具

`ask_user_question` 接受以下参数：

- `questions`：必填的非空问题对象数组。
- `id`：每个问题必填的稳定 id，会原样包含在回答中。
- `question`：每个问题必填的问题文本。
- `header`：可选的简短标题。
- `detail`：可选的 Markdown 决策背景（最多 2000 字符）。普通提问组件不会加载模型提供的远程图片。
- `options`：可选的 `label` 和 `description` 选项。推荐项放在首位并设置 `recommended: true`，标签使用当前对话语言。
- 选项的 `visual`：原生 `palette` 包含 2-5 个 `#RRGGBB` 颜色，`comparison` 包含 1-4 对事实标签和值，或使用当前会话可见且获准的栅格图像的 opaque `attachmentId` 作为 `image`。使用原生 `read_image(for_question: true)` 成功读取后获得该 ID。最多六个图像选项，仅允许 PNG/JPEG/WebP，每张不超过 2 MiB 且每边不超过 2048 像素。可选说明文字用于解释；只提交原始选项标签，不接受 URL、文件路径或远程资源。
- `multi_select`：该问题是否可以返回多个选中的选项。

工具调用 `ctx.userQuestions.ask()`，并返回规范的 `{ answers: [{ id, selected, custom? }], automatic? }`。`selected` 包含选项标签；`custom` 携带自由填写的回答，对于多选题会补充 `selected`，对于单选题则会覆盖它。仅当截止时间选择了推荐项时才会带有 `automatic: true`；它只解决当前决定，从不表示任务完成。Native 渲染器会在适用时保留紧凑的 JSON 文本形式 `{ "answers": [{ "id": "...", "selected": ["..."], "custom": "..." }], "automatic": true }`。

## 职责

此包是用户交互 seam 的Consumer 包。它不渲染 UI，也不了解输入的收集方式；它只将模型参数转换为 `AskUserQuestionRequest`，并把用户回答返回给 agent loop（智能体循环）。

## 模型体验

### 工具 schema

#### 模型看到的内容

模型看到生成的 [`ask_user_question` schema](../../../docs/tool-catalog.zh.md#phoenix-aidsh-tool-ask-user)，包含问题 ID、提问、标题、背景、选项及多选标志。本地精简工具目录保留已准入的提问工具，不会扩大受限智能体的权限。

#### Token 影响

工具可见时，每个请求都会产生固定的 schema token 开销。

#### KV Cache 影响

只要定义和可见性保持不变，前缀即可稳定复用。插件生命周期变化或作用域限制可能会使从此 schema 起的缓存复用失效。

### 工具调用历史与结果

#### 模型看到的内容

模型提出的完整问题保留在 assistant 工具调用参数中。用户回答后，下一步会看到精确采用 `{"answers":[{"id":"<id>","selected":["<label>"],"custom":"<text>"}]}` 形式的紧凑 JSON；截止后还会看到 `"automatic":true`。不使用 `custom` 时会省略该字段，`selected` 可以包含零个、一个或多个标签。自动结果只是步骤决定，不是完成、取消或阻塞；活动任务必须继续。调用等待期间的 UI 交互不属于模型上下文。

#### Token 影响

参数和回答 JSON 是依数据而定的保留 token；等待用户时不会产生 token 开销。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与暂缓事项

- **待处理问题会阻塞工具调用，直至用户作答**：该工具未声明 `timeout-policy` 预算；取消仅沿用当前轮次的 `exec.signal`。
- **运行时中归属于其他 agent 的 subagent 不能向用户提问**：`ask_user_question` 会以 `DELEGATED_CALLER` 拒绝归属于另一个 agent 的存活子级；该子级必须在最终结果中包含尚未解决的问题或决策。持久谱系不能决定这一边界，因此带有谱系的会话恢复为运行时根后可以正常提问。
- **Native 回答渲染为 JSON 文本**：规范值仍为结构化数据，但模型侧结果使用紧凑 JSON，而非更丰富的内容块词汇。

**敏感 ASK 与临床记录。** 症状、用药、身份和医疗授权等问题可设置 `sensitive: true`：超时只返回空答案，不能推测患者的同意。仅当本机配置 `PHOENIX_CLINICAL_VAULT_KEY` 才启用 `clinical_longitudinal`，使用现有 ASK 确认后对每位患者的事件加密保存或读取。普通会话日志仍需单独管理保留期限。

**Explicit human decisions / 明确由用户决定。** 用户要求亲自选择时使用 `require_human: true`。系统也会识别当前真人消息中的明确等待请求。在线问题没有自动倒计时，用户可以回答、跳过或取消。推荐选项不代表同意。Host 重启后尚不能恢复未完成的问答调用。
