---
name: delegate-to-model
description: >-
  Discover and delegate tasks to user-configured third-party OpenAI-compatible
  subagents based on their role description, priority, reasoning depth, and
  permission mode. Use when the user asks to use a third-party model/subagent,
  or when a specialized/multi-model opinion or review would help.
---

# Delegating Tasks to Third-Party Subagents

This plugin exposes user-configured third-party model subagents via MCP tools (`subagent_list`, `subagent_run`, `subagent_continue`, `subagent_parallel`).

## Workflow

1. **Discover available subagents first**:
   Call `subagent_list` to get all enabled subagents, already sorted by `priority` (highest first).
   - If the list is empty, tell the user to open **子代理中心** in the left sidebar (below Plugins) to add an API provider and create a subagent.

2. **Select by role & priority**:
   - Match the task against each subagent's `description` (its intended role and strengths).
   - Among suitable candidates, prefer the one with the **highest `priority`**.
   - Respect `mode`:
     - `chat`: pure reasoning/review (fast; pass key snippets or `context_files` in `prompt`).
     - `readonly_agent`: can inspect files in `workspace_root` using `list_dir`, `read_file`, and `grep_search`. Always pass `workspace_root` when calling it on a codebase task.
     - `write_agent`: can also edit files and run commands in `workspace_root`. Only use when edits/execution by that subagent are desired.
     - `image_gen`: calls an OpenAI-compatible image generation endpoint (`/images/generations`) and saves the generated image(s) into `workspace_root/<output_dir>` (default `generated-images`). Always pass `workspace_root` (and `output_dir` if a specific folder is desired).
     - `antigravity_image_gen`: uses the user's own Antigravity account built-in `image-generator` subagent (no third-party API key required). When selected, **do not** call `subagent_run`; instead directly call Antigravity's native `invoke_subagent(TypeName: "image-generator", Role: <agent.name>, Prompt: <combined systemPrompt + task>)`.

3. **Delegate & follow up**:
   - Call `subagent_run` with `agent_id`, a clear `prompt`, and (if applicable) `workspace_root` and `context_files`.
   - Use `subagent_continue` with the returned `session_id` if you need follow-up clarification from the same subagent.
   - Use `subagent_parallel` when the user wants multiple third-party models to review or solve a task concurrently.

4. **Fallback on error**:
   - If the highest-priority subagent fails (rate limit, timeout, or API error), retry with the next highest-priority matching subagent from `subagent_list`.
