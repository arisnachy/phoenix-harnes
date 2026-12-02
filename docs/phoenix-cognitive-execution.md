# Native cognitive execution

English | [中文](phoenix-cognitive-execution.zh.md)

HARDNESS adds compact guidance to substantive turns. The guide uses the effective request route and scoped evidence to suggest narrow evidence reads, targeted verification, and a bounded recovery step when work fails. Local models receive the shorter form. The assembled request header records the guide for replay. The existing session-learning service supplies relevant proven procedures and recovery lessons.

When a fresh worker provider is available, the model can call `phoenix_cognitive_execute` for work that benefits from separate inferences.

- **analyze** accepts a task and 2–6 authorized, non-sensitive source units of up to 2,400 characters each. With optional `sliceBytes` from 256 to 2,400, it accepts 1–6 supplied units of up to 14,400 characters each and splits them into at most six UTF-8 fragments before inference. The result tracks original source IDs and reports fragment counts in sliced mode. Each fragment receives a separate inference. Findings are reduced in groups of three when needed and then synthesized.
- **experiment** evaluates two supplied prompts on the same 2–3 independently authored reserved cases. Each prompt and case receives a fresh inference. HARDNESS compares results against expected answers outside the worker and reports exact matches and regressions.
- **optimize** proposes one candidate from 1–2 training examples by default. For an explicit comparison, pass `request.explore.strategies` with exactly two distinct `{id, direction}` entries. Each direction produces a candidate independently. The candidates share the same baseline observations and reserved cases. The result includes per-case matches, ranking and regressions. The two-strategy path uses at most 11 inference calls. Duplicate inputs and training/evaluation overlap are rejected. Candidates require manual adoption.

Workers run sequentially on the selected model and provider. A Phoenix Local worker accepts plain-text output and uses a child prompt sized for local context limits. Other routes use the existing structured result protocol. A local result requires a matching recorded provider and model in the child session. Evidence fragments and test inputs are marked as data in worker instructions. Workers filter inherited tools, have a delegation depth cap of one, and share the tool call's two-minute deadline and cancellation signal.

Use the tool when the evidence or evaluation justifies extra inferences and there is enough mission budget. Pass only material authorized for the selected route. Fresh sessions can share global memory. Existing permission and verification requirements apply. Exact-match scores measure the supplied cases and depend on how those cases were authored.
