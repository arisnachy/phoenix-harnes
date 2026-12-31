# @phoenix-ai/dsh-tool-google-workspace

[English](README.md) | 中文

这是基于 Host 所有的 `ctx.googleApi` broker 的面向模型 Gmail、Google Calendar、Google Drive 与受限高级 Google Workspace 工具。该包永远不会接收 OAuth access token、refresh token、authorization code、PKCE verifier 或任意目标 URL：Host broker 固定每个 Google API 根地址和所需 scope，并只在最终网络边界注入 Bearer token。

专用工具覆盖 Gmail 搜索/读取/发送、Calendar 事件列表/创建、Drive 和 Contacts 搜索，以及受限的只读 Docs、Sheets 和 Slides 操作。`google_workspace_request` 是尚未拥有专用工具的 Workspace 操作的受限补充入口；它仍只接受一个枚举的 Google 服务和该服务下的相对路径。

## 专用文档读取

- `google_docs_read` 接受确切的文档 ID 或规范共享 URL，返回受限的标签页文本和表格。仅元数据模式列出标签页身份而不读取正文。部分投影会明确标记。
- `google_sheets_metadata` 列出工作表 ID、标题和网格尺寸而不读取单元格。`google_sheets_read_range` 要求明确指定工作表的受限 A1 矩形范围，保留字面类型值或公式文本，绝不执行公式。
- `google_slides_metadata` 列出按顺序排列的页面 ID。`google_slides_read_page` 读取一个确切页面的受限可见形状及表格文本，不包含演讲者备注或图像 URL，也不证明视觉保真度。

这些工具使用固定服务路径和字段掩码，仅通过现有 broker 发出 GET 请求，不增加 OAuth scope。文本和单元格是不可信数据。授权被拒、响应格式错误、身份不匹配或原始响应过大时均以安全方式拒绝。

## 模型体验

### 已连接的 Google Workspace 工具

#### 模型看到什么

当该包和 `googleApi` 服务挂载后，模型会获得稳定的 Gmail、Calendar、Drive、Contacts 与文档读取 JSON 工具 schema，以及受限高级请求工具。模型只看到操作参数和不含秘密的 API 结果。授权由用户通过 Phoenix Settings 完成，并保持在模型请求之外。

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
- Docs、Sheets 和 Slides 的专用操作仅用于读取。较少使用的操作仍通过现有受限的 `google_workspace_request` 及变更审批。
- 高级请求工具故意不接受任意 URL、调用方认证 header、cookie 或调用方选择的 OAuth scope。
