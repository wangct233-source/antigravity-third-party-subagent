# Third-Party Subagent Hub

You have access to user-configured third-party OpenAI-compatible subagents through the `subagent-hub` MCP server (`subagent_list`, `subagent_run`, `subagent_continue`, `subagent_parallel`).

- When the user asks to delegate a task to a third-party model/subagent, or when a second opinion / specialized review from configured external models is appropriate, read the `delegate-to-model` skill and call `subagent_list` first.
- Choose among enabled subagents by matching their `description` and preferring the highest `priority`.
- Users can manage API providers, fetch supported models, set reasoning depth, and edit subagent priorities in **子代理中心** (left sidebar below Plugins).
