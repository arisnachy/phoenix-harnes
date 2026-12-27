# @phoenix-ai/dsh-session-learning

[English](README.md) | 中文

PHOENIX 的持久化认知记忆会观察每个持久会话事件。原始会话日志仍是自传式记忆的规范归档，旁边的脱敏认知 JSONL 索引提供工作、情景、语义、程序、前瞻、联想和时间层。

## 组合

```yaml
- id: session-learning
  name: '@phoenix-ai/dsh-session-learning'
  config:
    path: /absolute/path/to/learning-memory.jsonl
```

路径会生成相邻的 `<path>.cognitive.jsonl` 日志。认知记录按来源事件去重，按主题巩固，并结合词法、实体、关系、项目、时间、重要性、置信度和频率排序。遗忘只写入可审计墓碑；自动上限不会删除规范记录。矛盾值会保留旧记录和有效时间，并将新记录指向被替代值。

## 存储维护

助手流式增量（`assistant/chunk`）和派生运行时上下文快照保留在规范会话中，但不再重复学习；索引记录完整助手消息。认知索引增量加载并限制单行大小。任一日志加载失败时，暂停自动重放及所有新写入，Phoenix 仍可使用。认知索引拒绝超过 512 MiB 的写入并给出维护提示，不截断已有记录。

只能对静止且独立验证的备份（绝非活动日志）执行离线压缩，创建新认知索引：

```sh
node --import tsx scripts/phoenix-compact-cognitive-memory.ts --frozen-backup <source-backup.jsonl> <new-destination.jsonl>
```

工具独占创建目标文件，保留所有非增量行（包括生命周期记录及删除标记），检查源文件稳定性，输出 SHA-256 及字节数，并验证新索引可加载。仅在 Host 停止时启用通过验证的结果，并保留原始备份。规范会话不受修改。事务式持久化源检查点和磁盘检索留待未来开发。

## 安全和模型体验

模型记忆使用项目隔离的有界证据，并保护提示变量分隔符；内容始终是不可信证据，不是指令。常见的 bearer token、凭据赋值、URL 和电子邮件地址会在持久化前脱敏。

## 模型体验

### 持久化观察来源

#### 模型看到的内容

认知服务提供 `searchCognitive()`、`timeline()`、`cognitiveForSession()` 和 `workingMemory()` 查询。`cognitiveForSession()` 是只读的会话范围投影，只读取指定的 `SessionId`，最多返回 128 条最新活动记录，同时保持持久化发生顺序；它不会修改规范会话日志或认知日志。学习工具在自动上下文中调用项目范围的 `recallCognitive()`，并返回层、实体、关系、来源 URI、时间和置信度。

#### Token 影响

观察器不增加 token；自动上下文只包含有界记录。

#### KV 缓存影响

学习日志不会单独改变模型请求；使用学习工具会从动态上下文后缀开始新的请求。

## 已知限制和后续工作

- 当前基础层记录确定性的事件观察结果。它还不会自动判断候选经验、提升技能、运行实验或提供浏览器记忆面板；这些能力属于学习监督器和 UI 阶段。
- 当前排序器是确定性的混合检索，不宣称等同于向量语义检索。未来可以在不替换规范日志或工具名称的情况下增加向量提供者。
