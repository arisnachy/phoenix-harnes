# @phoenix-ai/dsh-tool-google-workspace

[English](README.md) | 中文

这是基于 Host 所有的 `ctx.googleApi` broker 的面向模型 Gmail、Google Calendar、Google Drive 与受限高级 Google Workspace 工具。该包永远不会接收 OAuth access token、refresh token、authorization code、PKCE verifier 或任意目标 URL：Host broker 固定每个 Google API 根地址和所需 scope，并只在最终网络边界注入 Bearer token。

专用工具涵盖 Gmail 搜索/读取/发送、Calendar 事件列表/创建、Drive 与 Contacts 搜索，以及有界的 Docs、Sheets、Slides 读取和明确的 Docs 私有副本追加文本及新建私有样式文档功能。`google_workspace_request` 用于尚无专用工具的 Workspace 操作；它仅接受枚举的 Google 服务以及该服务根路径下的相对路径。

经人工审查的 google_calendar_create_event 默认还会请求在已确认事件开始前 30 分钟发送 Phoenix 私有本地提醒（reminder_minutes 为 0–10080 的整数；remind_in_phoenix=false 可关闭）。原生关联路径在写入时固定同一账户与日历，并返回独立的 phoenixReminder 凭据。本地提醒无法排程时，不会重复创建已确认的事件。投递时，Host 使用同一账户重新验证确切事件，调整已移动事件的提醒，抑制已取消或无法验证的事件，并且不唤醒 LLM。既有 Google 提醒保持不变。非原生连接器可创建经审查的事件，但将本地关联提醒报告为不可用。

## 专用文档读取

- `google_docs_read` 接受确切的文档 ID 或规范共享 URL，返回受限的标签页文本和表格。仅元数据模式列出标签页身份而不读取正文。部分投影会明确标记。
- `google_sheets_metadata` 列出工作表 ID、标题和网格尺寸而不读取单元格。`google_sheets_read_range` 要求明确指定工作表的受限 A1 矩形范围，保留字面类型值或公式文本，绝不执行公式。
- `google_slides_metadata` 列出按顺序排列的页面 ID。`google_slides_read_page` 读取一个确切页面的受限可见形状及表格文本，不包含演讲者备注或图像 URL，也不证明视觉保真度。

这些工具使用固定服务路径和字段掩码，仅通过现有 broker 发出 GET 请求，不增加 OAuth scope。文本和单元格是不可信数据。授权被拒、响应格式错误、身份不匹配或原始响应过大时均以安全方式拒绝。

## Google Docs 私有副本编辑

- `google_docs_copy_append` 需要准确的源文档 ID、新的私有副本标题、现有标签页 ID 和要追加的原文。执行前必须让用户完整审阅并授权。
- 使用同一已授权的原生 Drive 和 Docs OAuth 会话，不切换帐号、不回退到 CLI、不共享副本、不修改源文档，也不自动重复结果不明确的写入。
- 核对账户拥有的根目录和副本权限、原文与副本文本、指定版本的写入，以及独立回读验证。复杂排版及 Sheets/Slides 编辑仍待实现。

## 创建带样式的私有 Google Docs

- `google_docs_create_styled` 在账户拥有的“我的云端硬盘”根目录创建新的可编辑原生文档，支持商务、编辑、科学和创意四类字体与色彩主题。
- 模型提供有界语义内容，包括标题、可选眉题与副标题，以及标题、正文、提示或说明段落。Host 计算原生文档样式与精确范围。
- 完整组合须经用户授权并绑定单一 OAuth 授权。操作验证新建私有文件、空标签页、版本、写入后的精确文本与字体样式，以及仅所有者权限。不确定的写入结果不会自动重试。
- 回读使用同一文档版本中确切的原生段落命名样式和 NORMAL_TEXT 来解析省略的冗余行内字体属性；缺失或含糊的样式证据仍会拒绝验证。回读不等于视觉页面排版验证。嵌入图像、表格、图表和复杂编辑仍待实现。

## 模型体验

### 已连接的 Google Workspace 工具

#### 模型看到什么

挂载 `googleApi` 服务和工具包后，模型会收到稳定的 Gmail、Calendar、Drive、Contacts、文档读取及私有副本追加操作的 JSON schema，以及有界的高级请求工具。模型只会看到操作参数和不含凭据的 API 结果。用户通过 Phoenix Settings 授权，此过程不进入模型请求。

##### 工具 schema

```markdown
See the generated Google Workspace entries in [the tool catalog](../../../docs/tool-catalog.md#phoenix-aidsh-tool-google-workspace).
```

#### Token 影响

已加载的工具 schema 会增加固定的提示词成本。Google 账户数据只会在显式工具调用后进入会话，并且大型响应正文在渲染前受到边界限制。

#### KV Cache 影响

只要该包保持挂载，工具定义就保持前缀稳定。OAuth 状态不会进入可复用前缀；API 结果只会追加在工具调用之后。

## 已知限制与暂缓事项

- Google OAuth 通过宿主管理的持久授权记录和静默令牌刷新，可在 Phoenix 正常重启后继续使用。默认本地凭据提供方仅允许所有者访问，但无法隔离蓄意恶意的同 UID 进程。需要更强隔离的部署应采用操作系统隔离的提供方。
- Google installed application 会在一次 consent 流程中请求配置好的 Workspace scope 集合；未授予 scope 的能力会 fail closed，并需要显式重新连接来改变授权。
- Sheets 和 Slides 专用工具仍为只读；Docs 支持明确授权的私有副本追加编辑和新建私有样式文档。其他操作使用现有的 `google_workspace_request` 以及变更审批机制。
- 高级请求工具故意不接受任意 URL、调用方认证 header、cookie 或调用方选择的 OAuth scope。
