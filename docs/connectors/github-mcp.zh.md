# PHOENIX 中的 GitHub MCP：创建并配置个人访问令牌

[English](github-mcp.md) | 中文

GitHub MCP 让 Kira 能在 PHOENIX 中读取仓库、提交、议题、拉取请求、发行版及 GitHub Actions 工作流。

**这不是 GitHub Copilot。** GitHub Copilot 是独立的模型提供商。GitHub MCP 的官方远程服务器位于 `https://api.githubcopilot.com/mcp/`，但这个域名不意味着必须登录 GitHub Copilot。

## 1. 创建细粒度个人访问令牌

1. 打开[创建 GitHub 细粒度 PAT](https://github.com/settings/personal-access-tokens/new) 并登录。
2. 在 **Token name** 中输入 `Phoenix GitHub MCP`。
3. 在 **Expiration** 中选择有限的有效期，例如 **90 天**。
4. 在 **Resource owner** 中选择自己的账户，或授权你访问仓库的组织。部分组织需要审批此类令牌。
5. 在 **Repository access** 中选择 **Only select repositories**，只选 PHOENIX 需要的仓库。
6. 在 **Repository permissions** 中仅授予必要权限：

   | 权限 | 初始访问权限 | 何时扩展 |
   |---|---|---|
   | **Metadata** | 读取（自动） | 无需扩展 |
   | **Contents** | 只读 | 创建或编辑文件时使用读写权限 |
   | **Issues** | 只读 | 新建议题或修改议题时使用读写权限 |
   | **Pull requests** | 只读 | 创建或编辑拉取请求时使用读写权限 |
   | **Actions** | 查看 CI 和工作流时使用只读权限 | 仅在需要管理运行时扩展 |

   某些操作可能需要 GitHub 规定的额外权限。只读任务不应授予写权限。
7. 选择 **Generate token** 后复制令牌。GitHub 不会再次显示其值。

## 2. 在 PHOENIX 中连接

1. 更新到支持通过 PAT 使用 GitHub MCP 的 PHOENIX 版本，然后重启 Host。
2. 打开 **设置 → 连接器 → GitHub**。
3. 尚未安装时，选择 **安装 GitHub MCP**。
4. 选择 **配置 GitHub 令牌**，将令牌填入 **GitHub 卡片的秘密字段**，不要发到对话中。
5. 选择 **继续**。PHOENIX 将令牌保存到本地凭据库，引用名为 `GITHUB_MCP_TOKEN`，并重新连接服务器。`managed.patch.yml` 文件**只保存引用名**，不会保存令牌值。
6. 确认状态为**正常运行**、MCP 工具可用，并能通过只读查询列出仓库。

## 3. GitHub 仍无法连接时

- **令牌被拒绝（401/403）：** 检查有效期、资源所有者、所选仓库、组织策略和细粒度权限。
- **已连接却没有工具：** 检查 MCP 运行时的实际状态，而不是只看 `gh auth status`。GitHub CLI 和 GitHub MCP 是不同的连接方式。
- **OAuth 动态注册被拒绝：** 更新 Host。远程 GitHub 服务器不支持 DCR。PHOENIX 应使用 PAT 流程，而不是请求不存在的 OAuth 页面。
- **`managed MCP patch row N is invalid`：** 更新到可以识别该 GitHub PAT 配置的版本。不要删除文件或粘贴文件内容，其中可能包含敏感配置或引用。
- **令牌已撤销或过期：** 再次打开 **配置 GitHub 令牌**，替换令牌并验证工具是否重新连接。

## 安全

- 不要在聊天、截图、仓库、日志或共享链接中发布令牌。
- 优先使用**细粒度 PAT**，只允许访问所需的仓库。
- 在 [GitHub → Settings → Personal access tokens](https://github.com/settings/personal-access-tokens) 中查看和撤销令牌。
- **GitHub Copilot 的 OAuth（模型）** 与 **GitHub MCP 的令牌访问（仓库）** 是两回事。

官方参考资料：

- [GitHub：管理个人访问令牌](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
- [GitHub MCP Server](https://github.com/github/github-mcp-server)
