# Antigravity Third-Party Subagent Hub (子代理中心)

An Antigravity plugin that lets the main agent delegate tasks to **third-party OpenAI-compatible AI models** (OpenAI, DeepSeek, Qwen, OpenRouter, Ollama, vLLM, or custom relays) as configurable subagents.

It includes a **full-page sidebar UI** (`子代理中心`, right below Plugins) built on Antigravity MCP Apps (`ext-apps`).

## Features

- **Sidebar Management UI (`子代理中心`)**: Manage API providers, custom subagents, and quick tests directly inside Antigravity.
- **OpenAI-Compatible Providers & Model Discovery**:
  - Configure multiple API endpoints (`Base URL` + `API Key`).
  - One-click **Fetch Models** (`GET /models`) to inspect supported models under your API + Key and pick them from a searchable dropdown.
- **Custom Subagent Profiles & Priority Routing**:
  - Define each subagent's **Name**, **Role / Purpose (`description`)**, **System Prompt**, **Model**, and **Priority (`1–100`)**.
  - The main agent calls `subagent_list` (sorted by priority descending) to pick the highest-priority matching subagent and fall back if needed.
- **Reasoning / Thinking Depth Control**:
  - Configure `reasoning_effort` (`default`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`) plus optional `extraBodyJson` (e.g., `{"enable_thinking": true}`).
- **Five Permission & Execution Modes**:
  - `chat`: Pure conversation / review (fast, no workspace tools).
  - `readonly_agent`: Sandboxed read-only workspace tools (`list_dir`, `read_file`, `grep_search`) in a multi-step tool-calling loop.
  - `write_agent`: Adds `write_file` and `run_command` inside `workspace_root`.
  - `image_gen`: Calls OpenAI-compatible `/images/generations` (supports `size`, `quality`, and custom `extraBodyJson`), saves generated images to disk, and previews them in the Quick Test UI.
  - `antigravity_image_gen`: Routes image generation/editing directly to your own Antigravity account's built-in `image-generator` subagent (zero third-party API key required, unified priority scheduling).
- **Parallel & Multi-turn Execution**: Supports `subagent_run`, `subagent_continue` (session memory), and `subagent_parallel` (concurrent multi-model review).
- **Zero-Config Ready**: Both `server/dist/index.mjs` and `ui/dist/index.html` are pre-bundled in this repository—only Node.js (v18+) is required.

## Installation (Zero-Config)

Clone this repository into your Antigravity global plugins directory:

### Windows (PowerShell)
```powershell
git clone https://github.com/wangct233-source/antigravity-third-party-subagent.git "$env:USERPROFILE\.gemini\config\plugins\third-party-subagent"
```

### macOS / Linux
```bash
git clone https://github.com/wangct233-source/antigravity-third-party-subagent.git ~/.gemini/config/plugins/third-party-subagent
```

Antigravity discovers the plugin automatically. Open **Plugins / Customizations** to verify `third-party-subagent` is enabled, then click **子代理中心** in the left sidebar (below Plugins).

## Usage

1. Open **子代理中心** in the left sidebar.
2. Go to **API 服务商** → Add your OpenAI-compatible `Base URL` and `API Key` → Click **拉取支持模型** to verify and cache available models.
3. Go to **子代理列表** → Click **+ 新建子代理** → Set its role description, model, priority (`1–100`), reasoning depth, and permission mode.
4. Use **快速测试** to verify responses, or simply ask Antigravity in chat (e.g., *"Delegate a code review of this module to my highest-priority subagent"*).

## Security & Data Storage

- API keys and subagent configs are stored locally in Antigravity's `${PLUGIN_DATA}/config.json` and are **never** exposed to the main agent (`app_*` management tools have `visibility: ["app"]`).
- Workspace tools (`list_dir`, `read_file`, `grep_search`, `write_file`) enforce path sandboxing inside `workspace_root`.

## Development (Optional)

If you modify files in `server/src/` or `ui/src/`:

```bash
# Rebuild UI single-file bundle
cd ui && npm install && npm run build

# Rebuild standalone server bundle
cd ../server && npm install && npm run build
npx esbuild src/index.ts --bundle --platform=node --format=esm --banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);" --outfile=dist/index.mjs
```

## License

MIT
