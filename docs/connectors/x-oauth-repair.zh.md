# X/Twitter：修复 Phoenix 中的 OAuth

[English](x-oauth-repair.md) | 中文

## 区分身份

- `x-docs`：公开的官方文档；**不**为账号授权。
- `x-api`：用户自己的 X 账号；需要 X Developers 应用和 OAuth 2.0 授权同意。
- `x-api-phoenix`：Phoenix 先前创建并验证的自有 X 账号，使用独立身份和用户凭据。正式注册可能需要人工介入。

Phoenix 通过本地 MCP 安装官方 [xurl](https://github.com/xdevplatform/xurl) 桥接。进程正在运行、连接器卡片可见或能列出工具，**都不证明会话已认证**。

## 授权

1. 打开 [X Developer Console](https://console.x.com/)，确认应用启用了 OAuth 2.0，并拥有适合任务的权限。重定向 URL 必须与 `http://localhost:8080/callback` **完全一致**，除非已在 xurl 中按官方方式配置了其他 URL。
2. **只**在“设置 → 连接器 → X”中输入 Client ID 和 Client Secret。Phoenix 通过受保护的保管库引用将凭据传给 MCP 进程，不作为命令行参数或聊天消息。官方 xurl 可执行程序还会在 Windows 用户配置文件中保存自己的凭据和令牌（`~/.xurl/auth.yml`）。保护该配置文件，不要在聊天中读取或复制该文件。
3. 安装或重新连接 `x-api`。xurl 桥接首次授权时会打开运行 Phoenix 的 Windows 用户的浏览器。如果未打开，确认该 Host 可运行 `npx`、TCP 8080 端口未被占用，且登记的 URL 完全一致。首次完成 OAuth 可能需要几分钟。
4. 要在不泄露令牌的情况下做本地诊断，请在 **同一个 Windows 用户配置文件** 的终端运行 `npx -y @xdevplatform/xurl auth status`。如果应用已在本地登记而 xurl 无法处理回调，请遵循官方流程使用 `npx -y @xdevplatform/xurl auth oauth2 --headless`。不要将授权码或返回 URL 粘贴到聊天中。
5. 授权后，使用 `xurl whoami` 或 MCP 只读工具完成一次 **真实读取**。即使 OAuth 有效，如果应用不在所需的 API 环境或套餐内，仍可能出现 `client-not-enrolled`。X 套餐可能收费，Phoenix 不得静默开通。

**不要**将 xurl OAuth 与 HTTP MCP 服务器的通用 OAuth 混淆。通用 OAuth 无法自行注册 X Developer App。没有数据损坏证据时，修复不得删除有效的身份、刷新凭据或令牌。用户的 X 授权绝不能复用于 Phoenix 自有账号。

## 快速诊断

| 症状 | 检查事项 |
| --- | --- |
| 安装后未打开认证页面 | 检查 xurl、Host 进程、Windows 浏览器、回调 URL 和 8080 端口 |
| 回调页面被拒绝 | X Developers 的 URI 必须与 xurl 实际使用的 URI 完全一致 |
| 401 或令牌过期 | 在 xurl 中为正确的账号和应用重新授权 |
| `client-not-enrolled` | 检查 X API 套餐和 Production 环境；这不是浏览器问题 |
| MCP 显示活跃但无法查询数据 | 这只证明进程和工具存在，不证明 OAuth 有效。尝试一次真实读取 |

来源：[官方 xurl](https://github.com/xdevplatform/xurl)、[官方 X MCP 指南](https://github.com/xdevplatform/docs/blob/main/tools/mcp.mdx)。
