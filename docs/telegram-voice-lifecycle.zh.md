# Telegram 与 Phoenix 之间的语音生命周期

[English](telegram-voice-lifecycle.md) | 中文

本文定义未来 Telegram 渠道的传输约定，不表示 Telegram 机器人或电话通话传输已存在。

- 文本命令必须进入 Phoenix agent（智能体）的普通收件箱。它们**不得**切换全局免提标志或启动 Codex Realtime。
- Telegram 语音留言是有限长度的音频消息：先转录，再提交一个普通的 harness 对话轮次，发送文本（也可发送有限长度的语音回复），然后释放音频资源。
- 定时语音邀请并不是正在进行的通话。只有用户明确接受后，才能使用 Codex app-server 登录开启获授权的麦克风和 WebRTC 会话。
- 每个已接受的实时通话都有一个所有者和一条停止路径。挂断、页面隐藏事件 `pagehide`、麦克风轨道结束、不可恢复的 WebRTC 故障、断开超过 30 秒，或 5 分钟未收到语音事件，都会释放 WebRTC、音频、麦克风和 Codex 伴随线程。结束语音**绝不会取消 Phoenix harness 任务**。
- Telegram 消息、延迟的网络回调、agent 完成任务或主动通知均不得静默重启语音会话。除非用户明确开启新通话，后续通知使用文本。
- 即使浏览器无声退出，Host 也会在 60 分钟后结束孤立的远程 Codex 通话。这是安全上限，并不是取消 harness 作业的理由。
- 远程停止按尽力而为处理，绝不能让本地界面卡在语音模式。必须先同步清理，再等待网络调用。
- 对入站 Telegram 更新去重，并要求 Telegram 用户或聊天 ID 位于允许名单中。绝不向 Telegram 发送 OAuth Cookie 或 Codex 凭据。
- 主动消息须遵守免打扰时段和频率限制，并允许用户关闭。
- 原生 Codex ChatGPT 登录语音路径与按用量计费的 API 密钥分开；原生实时语音不可用时，如实报告，不得声称其正在运行。
