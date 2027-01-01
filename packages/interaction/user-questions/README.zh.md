# @phoenix-ai/dsh-user-questions

[English](README.md) | 中文

用户交互 Service Definition。它定义 `ctx.userQuestions`，供面向模型的工具或权限插件在需要暂停工作并询问人类决定时使用。

## 服务：`UserQuestionService`（ctx 键：`userQuestions`）

### 公开 API

- `ctx.userQuestions.registerProvider(provider): () => void` 注册 UI 侧提供方。同一上下文中只能有一个活跃提供方；dispose（资源释放）会将其注销。
- `ctx.userQuestions.ask(request): Promise<AskUserQuestionAnswer>` 向活跃提供方提问并等待回答。

### 关键类型

- `AskUserQuestionRequest`：`{ questions: [{ id, question, detail?, header?, options?, multiSelect?, intent? }], agent?, signal?, deadline? }`；`detail` 提供辅助文本，提供方会将其随问题一起渲染，而不会将其变成选项标签。`deadline` 由 `ask()` 注入，默认在 60 秒后到期。如提供 `agent`，它必须与注册表中的存活运行时根 agent（智能体）是同一对象。
- `AskUserQuestionOption`：`{ label, description?, recommended? }`；`recommended: true` 指定请求到期时自动采用的选项。
- `QuestionDeadline`：`{ requestedAt, expiresAt }`，由提供方与浏览器共享的绝对毫秒截止时间。
- `AskUserQuestionIntent`：`{ kind: 'plan-review', approve }`；即下文的带标签呈现意图。
- `AskUserQuestionAnswer`：`{ answers: [{ id, selected, custom? }], automatic? }`；`automatic: true` 表示 Phoenix 在截止时间后选择了推荐项。
- `UserQuestionProvider`：包含 `ask(request)` 的 UI 实现。
- `UserQuestionError`：`HarnessError` 的子类，包含 `EMPTY_QUESTIONS`、`BAD_INTENT`、`NO_PROVIDER`、`DUPLICATE_PROVIDER`、`ASK_ABORTED`、`CALLER_NOT_LIVE` 和 `DELEGATED_CALLER` 等代码。

对于单选题，`custom` 会覆盖选中的选项，且 `selected` 为空。对于多选题，`custom` 可以补充 `selected` 中的标签。UI 可以把跳过的条目保留为 `{ id, selected: [] }`，既维持现有回答形态，也保留该批次中的其他回答。

请求包含 agent 时，`ask()` 会通过当前 `AgentRegistry` 验证该 agent 与注册表中的存活实例是同一对象，并且只允许运行时根调用。持久谱系不构成权限依据：带有历史委托深度的会话恢复为新的运行时根后可以提问；归属于另一个 agent 的存活子级即使持久化记录的委托深度为零也会被拒绝。不含 agent 的程序化请求继续沿用现有提供方路径。

请求在截止时间到达时会自动处理。显式的 `recommended` 选项优先；为了兼容模型生成的请求，仍支持 `(recommended)` 等推荐后缀。没有显式推荐的单选确认会优先选择 Cancel、No、Reject、Refuse、Stop 或 Read-only 等保守标签，否则选择第一个选项。多选只选择显式推荐的选项，否则使用空集合。主机拥有计时器，在重新连接或浏览器关闭后仍会应用同一个确定性回答。自动回答只解决当前决定，并带有 `automatic: true`，让模型和任务监督器继续执行；过期问题不会被解释为任务完成、取消或阻塞。

### 呈现意图

`intent` 声明某个问题本身就是一种已知决策，因此认识该标签的 UI 可以照此呈现——`plan-review` 表示 `detail` 是一份待审阅的计划，`dsh-plan-mode` 会在 `exit_plan_mode` 的问题上设置它。意图只改变呈现：遵循它的 UI 回答的仍是通用 UI 会发送的那些选项标签，不认识该标签的 UI 渲染通用选项列表，因此调用方两种情况下读到的回答字段相同。`approve` 指名表示批准的标签，而不依赖选项顺序。有两项断言无法通过类型表达，`ask()` 会以 `BAD_INTENT` 拒绝它们：`approve` 未命中该问题自身的任一选项，以及意图落在没有 `detail` 的问题上——而 `detail` 正是它自称在审阅的东西。

## 职责

这是 Service Definition 包。`@phoenix-ai/dsh-tool-ask-user` 等 Consumer 依赖此服务；Web 宿主运行时提供随产品交付的 Service Provider。循环保持不变：工具调用等待 Promise，工具结果随后恢复正常的 agent loop（智能体循环）。

## 模型体验

间接地，通过 `dsh-tool-ask-user`：它会将成功的提供方回答保留为紧凑 JSON，或返回以下失败之一：`Error: ask_user_question was aborted before the user answered`、`Error: ask_user_question requires at least one question`、`Error: human interaction requires the exact live calling agent when an agent is supplied`、`Error: human interaction is unavailable while the calling agent is owned by another live agent; include the unresolved question or decision in the child agent's final result`、`Error: no user-questions provider is registered` 或 `Error: <message>`。等待人类回答不会增加 token。

#### KV Cache 影响

不会直接使 KV Cache 失效；请求前缀的任何变更均由上述消费方负责。

## 已知限制与暂缓事项

- **每个上下文只能有一个提供方**：不支持路由或扇出到多个 UI；第二次注册会抛出 `DUPLICATE_PROVIDER`，未注册任何提供方时，`ask()` 会抛出 `NO_PROVIDER`，而不会降级。
- **词汇仅包含问题表单形态**：可供选择的选项加可选的自定义文本；更丰富的交互形态（文件选择器、diff 预览确认）尚无 seam 词汇。

**敏感问题。** `sensitive: true` 使逾期请求保留未作答状态（空 `selected`），即使有推荐选项也不能代替患者证词或知情同意。前端倒计时及断线恢复与此策略一致。

**Human-owned decisions / 用户决定。** `requireHuman: true` 或 `plan-review` 意图不设置自动截止时间；整组在线问题等待用户回答或取消。自动提交不能结束由用户决定的问题，有截止时间的提交必须符合 Host 的到期策略。未启用此模式的敏感问题仍保留原有空答案超时规则。问题可在同一 Host 在线时重新连接，Host 进程重启后尚不能恢复。

### 授权的图像选项

原生 `image` 视觉信息仅引用不透明的 SHA-256 附件 ID，不是路径或 URL。服务验证准确的实时根代理及其当前可见、已完成的用户消息或成功工具结果；未知、其他会话、隐藏、原始增量或超限引用以 `BAD_VISUAL` 拒绝。最多六个 PNG/JPEG/WebP 图像选项，每张不超过 2 MiB 且每边不超过 2048 像素；重复引用也占用一个选项。现有选项标签和截止时间语义不变。
