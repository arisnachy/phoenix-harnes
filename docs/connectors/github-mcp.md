# GitHub MCP in PHOENIX: create and configure a personal access token

English | [中文](github-mcp.zh.md)

GitHub MCP lets Kira read repositories, commits, issues, pull requests, releases, and GitHub Actions workflows from PHOENIX.

**This is not GitHub Copilot.** GitHub Copilot is a separate model provider. The official remote GitHub MCP server is at `https://api.githubcopilot.com/mcp/`, but that hostname does not require you to sign in to GitHub Copilot.

## 1. Create a fine-grained personal access token

1. Open [Create a fine-grained GitHub PAT](https://github.com/settings/personal-access-tokens/new) and sign in.
2. For **Token name**, enter `Phoenix GitHub MCP`.
3. Under **Expiration**, choose a limited lifetime, for example **90 days**.
4. Under **Resource owner**, select your own account or an organization that authorizes you to use its repositories. Some organizations must approve these tokens.
5. Under **Repository access**, choose **Only select repositories** and select only the repositories PHOENIX needs.
6. Under **Repository permissions**, grant only what you need:

   | Permission | Starting access | When to expand |
   |---|---|---|
   | **Metadata** | Read (automatic) | No expansion needed |
   | **Contents** | Read-only | Read and write to create or edit files |
   | **Issues** | Read-only | Read and write to open or edit issues |
   | **Pull requests** | Read-only | Read and write to create or edit pull requests |
   | **Actions** | Read-only to view CI and workflows | Expand only to manage runs |

   GitHub may require additional permissions for specific operations. Do not grant write access for read-only tasks.
7. Select **Generate token** and copy it once. GitHub will not display its value again.

## 2. Connect it in PHOENIX

1. Update to a PHOENIX version that supports GitHub MCP through a PAT and restart Host.
2. Open **Settings → Connectors → GitHub**.
3. If it is not installed yet, select **Install GitHub MCP**.
4. Select **Configure GitHub token** and enter the token **in the secret field on the GitHub card**, never in the conversation.
5. Select **Continue**. PHOENIX stores the token in the local vault under `GITHUB_MCP_TOKEN` and reconnects the server. The `managed.patch.yml` file stores **only the reference name**, never the value.
6. Verify the status is **operational**, the MCP tools are available, and a read-only query can list your repositories.

## 3. If GitHub still does not connect

- **Token rejected (401/403):** Check expiration, resource owner, selected repositories, organization policy, and fine-grained permissions.
- **Connected but no tools:** Check the actual MCP runtime status, not just `gh auth status`. GitHub CLI and GitHub MCP are separate.
- **OAuth dynamic registration rejected:** Update Host. The remote GitHub server does not support DCR. PHOENIX must use its PAT flow rather than requesting a nonexistent OAuth page.
- **`managed MCP patch row N is invalid`:** Update to a version that recognizes the exact GitHub PAT configuration. Do not delete the file or paste its contents; it can contain sensitive configuration or references.
- **Token revoked or expired:** Open **Configure GitHub token** again, replace the token, and verify that the tools reconnect.

## Security

- Do not post tokens in chats, screenshots, repositories, logs, or shared links.
- Prefer a **fine-grained PAT** limited to the repositories you need.
- Review and revoke tokens under [GitHub → Settings → Personal access tokens](https://github.com/settings/personal-access-tokens).
- **GitHub Copilot OAuth (models)** is separate from **GitHub MCP token access (repositories)**.

Official references:

- [GitHub: managing personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
- [GitHub MCP Server](https://github.com/github/github-mcp-server)
