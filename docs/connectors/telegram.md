# Telegram: receiving messages and talking to Kira

English | [中文](telegram.zh.md)

## Setup

1. In Telegram, create the bot with [@BotFather](https://t.me/BotFather) using `/newbot`.
2. In Phoenix, open **Settings → Connectors → Telegram · Kira**.
3. Save and verify the token. Phoenix stores it in the secure credential vault.
4. Select **Generate linking code (15 min)**. The code stays in the vault for 15 minutes, even if Phoenix restarts. In your **private** chat with the bot, type `/start 123456`, replacing the number with the one shown in Phoenix.
5. Once the bot confirms the link, send it a text request. Phoenix creates or resumes a session through the usual chat gateway, with the model, preset and tools. It shows a temporary “Kira is typing…” indicator while the agent works and sends Kira's generated answer as its first text message. If the model fails, it reports the failure instead of pretending there is a reply.
6. Select **Refresh status** to see whether the account is linked and the receiver is running.

## What it does and does not do

- The receiver uses `getUpdates` over HTTPS and needs a single active Phoenix Host. It does not need a public webhook.
- While Phoenix is closed, it cannot run tasks or respond. When it restarts, it requests recent messages that Telegram still retains.
- Only a user ID linked via a temporary code can submit requests. The receiver ignores group chats, bots and unauthorized senders.
- The offset is kept in local credentials and updates are processed in order. An update is not acknowledged before it is processed.
- Requests go through the `apiProxy.sessions.prompt` gateway rather than an unconfigured agent. The typing indicator refreshes about every four seconds and stops when work ends. If Telegram cannot show the indicator, execution continues normally. Results come from the agent, and failures are reported as failures.
- Telegram messages never start voice mode. Scheduled calls and incoming voice notes **are not implemented** on this channel.
- Changing the token removes the previous local link. **Disconnect** removes local credentials; use BotFather to revoke the token in Telegram too.

## Troubleshooting

- **Bot verified, receiver not confirmed:** Open Phoenix and check connectivity to `api.telegram.org`.
- **No linked user:** Generate a new code, send `/start CODE` and refresh. For a new bot, start the private chat as well.
- **`telegram-webhook-active`:** Another service registered a webhook. `getUpdates` cannot work until the webhook is disabled there.
- **`telegram-polling-conflict`:** Another process is reading `getUpdates` with the same bot. Close that process.
- **Kira could not open the session (`telegram-session-*`):** After an upgrade from an older version, the saved ID could refer to a session without a working directory or preset. Recovery now recognizes gateway sessions, automatically migrates legacy sessions even after restarts, and creates a new one if the original project changed. Do not delete or unlink the bot; earlier sessions retain their history. The error message includes a safe diagnostic code.
- **I receive confirmation but no final reply:** Older releases created Telegram agents without a model or preset. The updated receiver creates configured sessions through the gateway and replaces older active sessions without deleting their history. Update and restart Phoenix; there is no need to link the bot again. If it still happens, check the model provider and Host logs.
- **The message never arrives:** Check that no other installation is consuming `getUpdates` using the same token. Only one may act as the receiver.

Never paste tokens into chats, logs or repositories.
