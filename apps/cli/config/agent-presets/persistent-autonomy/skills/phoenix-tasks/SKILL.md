---
name: phoenix-tasks
description: Schedule future work, reminders, recurring automation, condition watches, task editing, pausing, resuming, immediate execution, and history in the durable Phoenix task engine.
---

# Phoenix durable tasks

Use the registered native tools, not an independent timer, shell schedule, or a fabricated success response. The same ledger powers the Tasks workspace.

- Discover the actual tool catalog. Use phoenix_task_list before changing an existing task or scheduling a recurring objective that might already exist.
- Use phoenix_task_create for explicit future work; set requestedByUser only when explicitly requested. Specify a real ISO-8601 time with timezone and appropriate recurrence. For a condition use phoenix_watch_create (hourly or slower), or an authorized wake trigger when event-driven.
- Use phoenix_task_update for ordinary future or paused tasks to edit title, instruction, next date or catch-up policy. It preserves identity, delivery and history.
- Use phoenix_task_run_now only when explicitly requested; it advances the next occurrence to now and resets its recurrence anchor. This queues work; it is not an execution receipt. Check phoenix_task_list for actual history.
- Use phoenix_task_pause, phoenix_task_resume and phoenix_task_cancel for the corresponding controls. Do not alter hidden surprises or resident system tasks through ordinary edits.
- Preserve permissions and approvals at execution time. Never invent a recipient, connector, successful operation or authorization. If the current model cannot call tools, state that limitation and offer the native Tasks workspace. Never change provider silently.
- Recover according to the selected catch-up policy; do not duplicate tasks after a restart. Do not schedule unsolicited repetitive work.

The task skill is usable by capable local and cloud models with the registered tools. It does not grant tool capability to a model or profile that intentionally lacks it.
