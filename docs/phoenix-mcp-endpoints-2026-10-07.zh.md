# Phoenix MCP：官方端点与身份验证核查（2026-10-07）

[English](phoenix-mcp-endpoints-2026-10-07.md) | 中文

本文依据各提供商发布的配置说明，核查 Host 在 `packages/host/plugin-inventory/src/mcp-managed.ts` 中固定的连接器。**文档核查不等同于使用真实用户账户完成身份验证**。运行时仍可能要求提供商批准、注册客户端、安装本地程序、登录或具备工作区使用权限。

| Phoenix 连接器 | MCP 传输地址／启动命令 | 身份验证与要求 | 官方参考 |
| --- | --- | --- | --- |
| **GitHub 官方远程服务**（从注册表发现，不属于预设的自动启动项） | `https://api.githubcopilot.com/mcp/` | 支持的 MCP 宿主可能提供 OAuth；GitHub 也支持使用 PAT 或应用令牌作为 Bearer 凭据。不同的 GitHub 客户端集成可能需要单独登录或配置令牌。GitHub 的代码与议题 MCP 工具不同于本地 GitHub CLI（命令行界面）。 | https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md |
| **Cloudflare API** | `https://mcp.cloudflare.com/mcp` | **优先使用 OAuth**：登录 Cloudflare 并选择权限；无人值守或 CI 场景可选用 API 令牌。**不要**用设置中的通用 Cloudflare API 密钥授权记录替代。默认使用节省令牌的 Cloudflare Code Mode；`?codemode=false` 会公开数千个工具，**不是**默认设置。 | https://github.com/cloudflare/mcp 和 https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/ |
| Cloudflare 文档（独立服务器，不自动安装） | `https://docs.mcp.cloudflare.com/mcp` | 提供商的文档 MCP，应作为独立服务器身份处理。 | https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/ |
| Cloudflare 可观测性（独立服务器，不自动安装） | `https://observability.mcp.cloudflare.com/mcp` | Cloudflare 托管的日志与分析 MCP；按需使用 OAuth。 | https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/ |
| **Supabase** | `https://mcp.supabase.com/mcp` | 用户 OAuth 支持动态客户端注册；交互式验证无需个人访问令牌。项目、只读与功能限制由可选 URL 查询参数指定，不得凭空构造。 | https://supabase.com/docs/guides/ai-tools/mcp |
| **Notion** | `https://mcp.notion.com/mcp` | 用户 OAuth。`/sse` 上的 SSE（Server-Sent Events）仅用作旧版客户端的备用方式。 | https://developers.notion.com/guides/mcp/get-started-with-mcp |
| **Linear** | `https://mcp.linear.app/mcp` | 使用支持动态客户端注册的 OAuth 2.1，也可选用 Bearer 凭据或 API 密钥。另提供只读地址 `/mcp/readonly`。 | https://linear.app/docs/mcp |
| **Canva** | `https://mcp.canva.com/mcp` | 需要 OAuth **以及获认可的客户端**：Canva Developer Portal 可签发 `client_id` 和 `client_secret`，并配置获授权的重定向 URI。DCR 保留用于向后兼容，但不保证任意未注册的 harness 都能接入。 | https://www.canva.dev/docs/apps/mcp/access/ 和 https://www.canva.dev/docs/apps/mcp/verify-app/ |
| **HeyGen** | `https://mcp.heygen.com/mcp/v1/` | MCP 使用用户 OAuth，不直接需要 HeyGen API 密钥；套餐或额度可能限制使用。 | https://www.heygen.com/blog/generate-ai-videos-with-claude 和 https://www.heygen.com/es-es/integrations |
| **Figma Desktop** | `http://127.0.0.1:3845/mcp` | 本地连接需要启动 Figma Desktop 并启用 MCP。该模式不使用浏览器 OAuth。Figma 的**远程** MCP 使用不同端点 `https://mcp.figma.com/mcp`，不可与桌面运行时互换。 | https://developers.figma.com/docs/figma-mcp-server/local-server-installation/ 和 https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/ |
| **Slack** | `https://mcp.slack.com/mcp` | OAuth 需要注册过的 Slack 应用和已知客户端 ID；自定义 harness 通常还需要客户端密钥及已获批准的重定向 URI。**不支持动态客户端注册。** 工作区的应用策略仍可能阻止访问。 | https://docs.slack.dev/ai/slack-mcp-server/ |
| **Brave Search** | `npx -y @brave/brave-search-mcp-server --transport stdio` | 需要 API 密钥 `BRAVE_API_KEY`，**不是**浏览器 OAuth。 | https://github.com/brave/brave-search-mcp-server |
| **Filesystem** | `npx -y @modelcontextprotocol/server-filesystem .` | 本地 stdio 服务器，不使用浏览器 OAuth。访问范围仅限已配置的根目录。 | https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem |
| **Memory** | `npx -y @modelcontextprotocol/server-memory` | 本地 stdio 知识图谱，不使用浏览器 OAuth。 | https://github.com/modelcontextprotocol/servers/tree/main/src/memory |
| **Fetch** | `uvx mcp-server-fetch` | 本地 stdio 进程，需安装 `uvx`；不使用浏览器 OAuth。 | https://github.com/modelcontextprotocol/servers/tree/main/src/fetch |
| **Devpost** | `https://devpost.com/mcp` | 在 Phoenix 中配置为远程 OAuth 集成。只有完成身份验证并检查工具后，才能确认就绪。提供商的公开文档和实际授权仍待核实。 | https://devpost.com/ |
| **Binance Agent OS** | `https://agent.binance.com/mcp/agentic` | 可选、受约束的连接器；账户活动与真实交易仍须用户明确批准。不纳入核心组件的自动安装。 | https://developers.binance.com/en/docs/agent-native/mcp-server |

## 界面与生命周期要求

1. MCP 状态为 `auth-required` 时，应通过该 MCP 自己的 `mcp-client/<server>` 流程执行 `Authorize`，而不是使用名称相近的旧版 API 令牌流程。对 **Cloudflare** 尤其如此。
2. 浏览器 OAuth 需要提供商给出有效的授权 URL。预留的浏览器标签页并不等同于同意授权页面；应在发现或注册期间说明进度，待提供商给出 HTTPS URL 后再跳转。
3. 没有 OAuth URL 表示失败或前置条件尚未满足，**不代表**登录成功。应提供可操作的说明，不要留下没有解释的空白标签页。
4. `installed` 仅表示配置已持久化；只有状态为 `ready` 且工具列表非空，才可显示工具可用。
5. 不得在每次启动时静默安装所有可选远程服务，也不得声称注册表中已发布的条目都支持一键安装。
