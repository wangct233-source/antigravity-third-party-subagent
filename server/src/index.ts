import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getSession, runSubagent } from './agent-loop.js';
import { fetchSupportedModels } from './openai-client.js';
import {
  DATA_DIR,
  loadStore,
  sanitizeProviderForUi,
  saveStore,
  sortSubagentsByPriority,
} from './store.js';
import type { ProviderConfig, SubagentConfig } from './types.js';
import { applyHotUpdate, checkForUpdates, getCurrentVersion } from './updater.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://subagent-hub/app.html';
const DEFAULT_HTML_PATH = path.resolve(__dirname, '../../ui/dist/index.html');

async function loadUiHtml(): Promise<string> {
  const customPath = process.env.SUBAGENT_HUB_HTML?.trim();
  const target = customPath || DEFAULT_HTML_PATH;
  try {
    return await fs.readFile(target, 'utf8');
  } catch {
    return '<!doctype html><html><body><h3>Subagent Hub UI not built yet.</h3><p>Run npm run build in ui/</p></body></html>';
  }
}

const server = new McpServer({
  name: 'third-party-subagent-hub',
  version: '0.1.0',
});

// 1. UI Resource
server.registerResource(
  'Subagent Hub UI',
  APP_URI,
  {
    description: 'Interactive management UI for third-party OpenAI-compatible subagents',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: await loadUiHtml(),
      },
    ],
  }),
);

async function getUiStatePayload() {
  const [store, version] = await Promise.all([loadStore(), getCurrentVersion()]);
  return {
    version,
    dataDir: DATA_DIR,
    providers: store.providers.map(sanitizeProviderForUi),
    subagents: sortSubagentsByPriority(store.subagents),
  };
}

// 2. Global + AuxPane Entrypoint Tool
server.registerTool(
  'open_subagent_hub',
  {
    title: '子代理中心',
    description: 'Open the Subagent Hub management UI to configure third-party OpenAI-compatible APIs, models, reasoning depth, and subagent priorities.',
    inputSchema: {},
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: '子代理中心' },
          { type: 'aux_pane', title: '子代理中心' },
        ],
      },
    },
  },
  async () => {
    const state = await getUiStatePayload();
    return {
      content: [
        {
          type: 'text',
          text: `Subagent Hub opened. Configured ${state.providers.length} provider(s) and ${state.subagents.length} subagent(s).`,
        },
      ],
      structuredContent: state,
    };
  },
);

// 3. App-only Management Tools (hidden from model)
const APP_ONLY_META = {
  ui: {
    visibility: ['app'],
  },
};

server.registerTool(
  'app_get_state',
  {
    title: 'Get Subagent Hub State',
    description: 'App-only: fetch providers and subagents',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const state = await getUiStatePayload();
    return {
      content: [{ type: 'text', text: 'OK' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'app_save_provider',
  {
    title: 'Save Provider',
    description: 'App-only: create or update an OpenAI-compatible API provider',
    inputSchema: {
      id: z.string().optional(),
      name: z.string().min(1),
      baseUrl: z.string().min(1),
      apiKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ id, name, baseUrl, apiKey }) => {
    const store = await loadStore();
    const existingIdx = id ? store.providers.findIndex((p) => p.id === id) : -1;
    const cleanUrl = baseUrl.trim().replace(/\/+$/, '');

    if (existingIdx >= 0) {
      const prev = store.providers[existingIdx];
      store.providers[existingIdx] = {
        ...prev,
        name: name.trim(),
        baseUrl: cleanUrl,
        apiKey: apiKey !== undefined && apiKey.trim() !== '' ? apiKey.trim() : prev.apiKey,
      };
    } else {
      const next: ProviderConfig = {
        id: id?.trim() || crypto.randomUUID(),
        name: name.trim(),
        baseUrl: cleanUrl,
        apiKey: apiKey?.trim() ?? '',
      };
      store.providers.push(next);
    }

    await saveStore(store);
    const state = await getUiStatePayload();
    return {
      content: [{ type: 'text', text: 'Provider saved.' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'app_delete_provider',
  {
    title: 'Delete Provider',
    description: 'App-only: delete a provider by ID',
    inputSchema: {
      id: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ id }) => {
    const store = await loadStore();
    store.providers = store.providers.filter((p) => p.id !== id);
    await saveStore(store);
    const state = await getUiStatePayload();
    return {
      content: [{ type: 'text', text: 'Provider deleted.' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'app_fetch_models',
  {
    title: 'Fetch Provider Models',
    description: 'App-only: fetch supported models from an OpenAI-compatible /models endpoint',
    inputSchema: {
      providerId: z.string().optional(),
      baseUrl: z.string().optional(),
      apiKey: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ providerId, baseUrl, apiKey }) => {
    const store = await loadStore();
    const provider = providerId ? store.providers.find((p) => p.id === providerId) : undefined;
    const targetUrl = baseUrl?.trim() || provider?.baseUrl;
    const targetKey = apiKey !== undefined && apiKey.trim() !== '' ? apiKey.trim() : provider?.apiKey ?? '';

    if (!targetUrl) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Missing baseUrl or valid providerId.' }],
      };
    }

    const models = await fetchSupportedModels(targetUrl, targetKey);
    if (provider) {
      provider.cachedModels = models;
      provider.lastFetchedAt = new Date().toISOString();
      await saveStore(store);
    }

    return {
      content: [{ type: 'text', text: `Fetched ${models.length} models.` }],
      structuredContent: {
        providerId: provider?.id,
        models,
        state: await getUiStatePayload(),
      },
    };
  },
);

server.registerTool(
  'app_save_subagent',
  {
    title: 'Save Subagent',
    description: 'App-only: create or update a third-party subagent profile',
    inputSchema: {
      id: z.string().optional(),
      name: z.string().min(1),
      description: z.string().min(1),
      systemPrompt: z.string().default(''),
      providerId: z.string().optional().default(''),
      model: z.string().optional().default(''),
      priority: z.number().min(1).max(100).default(50),
      reasoningEffort: z
        .enum(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'])
        .default('default'),
      extraBodyJson: z.string().optional(),
      mode: z
        .enum(['chat', 'readonly_agent', 'write_agent', 'image_gen', 'antigravity_image_gen'])
        .default('readonly_agent'),
      maxSteps: z.number().int().min(1).max(30).default(10),
      temperature: z.number().min(0).max(2).optional(),
      imageSize: z.string().optional(),
      imageQuality: z.string().optional(),
      enabled: z.boolean().default(true),
    },
    _meta: APP_ONLY_META,
  },
  async (input) => {
    const store = await loadStore();
    const isBuiltinImage = input.mode === 'antigravity_image_gen';
    if (!isBuiltinImage && (!input.providerId?.trim() || !input.model?.trim())) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'providerId and model are required for third-party modes.' }],
      };
    }
    const idx = input.id ? store.subagents.findIndex((s) => s.id === input.id) : -1;
    const record: SubagentConfig = {
      id: input.id?.trim() || crypto.randomUUID(),
      name: input.name.trim(),
      description: input.description.trim(),
      systemPrompt: input.systemPrompt ?? '',
      providerId: isBuiltinImage ? 'antigravity-builtin' : input.providerId.trim(),
      model: isBuiltinImage ? 'image-generator' : input.model.trim(),
      priority: input.priority,
      reasoningEffort: input.reasoningEffort,
      extraBodyJson: input.extraBodyJson?.trim() || undefined,
      mode: input.mode,
      maxSteps: input.maxSteps,
      temperature: input.temperature,
      imageSize: input.imageSize?.trim() || undefined,
      imageQuality: input.imageQuality?.trim() || undefined,
      enabled: input.enabled,
    };

    if (idx >= 0) {
      store.subagents[idx] = record;
    } else {
      store.subagents.push(record);
    }

    await saveStore(store);
    const state = await getUiStatePayload();
    return {
      content: [{ type: 'text', text: 'Subagent saved.' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'app_delete_subagent',
  {
    title: 'Delete Subagent',
    description: 'App-only: delete a subagent by ID',
    inputSchema: {
      id: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ id }) => {
    const store = await loadStore();
    store.subagents = store.subagents.filter((s) => s.id !== id);
    await saveStore(store);
    const state = await getUiStatePayload();
    return {
      content: [{ type: 'text', text: 'Subagent deleted.' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'app_test_subagent',
  {
    title: 'Test Subagent',
    description: 'App-only: send a quick test prompt to a subagent',
    inputSchema: {
      agentId: z.string().min(1),
      prompt: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ agentId, prompt }) => {
    const store = await loadStore();
    const agent = store.subagents.find((s) => s.id === agentId);
    if (!agent) {
      return { isError: true, content: [{ type: 'text', text: 'Subagent not found.' }] };
    }
    if (agent.mode === 'antigravity_image_gen') {
      return {
        content: [
          {
            type: 'text',
            text: `Subagent "${agent.name}" uses Antigravity's built-in account image-generator. Run it in chat via Antigravity's native invoke_subagent(TypeName: "image-generator", Role: "${agent.name}", Prompt: "...") instead of API test.`,
          },
        ],
        structuredContent: {
          agentName: agent.name,
          model: 'antigravity/image-generator',
          content: `该子代理绑定了「反重力账号内置生图 (image-generator)」，无需第三方 API Key。\n\n在 Antigravity 对话中让主代理调用它时，主代理会自动通过原生 invoke_subagent(TypeName: "image-generator") 执行生图/改图任务。`,
          durationMs: 0,
          usage: { total_tokens: 0 },
        },
      };
    }
    const provider = store.providers.find((p) => p.id === agent.providerId);
    if (!provider) {
      return { isError: true, content: [{ type: 'text', text: 'Linked provider not found.' }] };
    }

    const start = Date.now();
    const res = await runSubagent({
      agent: agent.mode === 'image_gen' ? agent : { ...agent, mode: 'chat' },
      provider,
      prompt,
      includeDataUrl: true,
    });
    const durationMs = Date.now() - start;

    return {
      content: [{ type: 'text', text: res.content }],
      structuredContent: {
        ...res,
        durationMs,
      },
    };
  },
);

server.registerTool(
  'app_check_update',
  {
    title: 'Check Plugin Update',
    description: 'App-only: check GitHub Releases for a newer plugin version',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const info = await checkForUpdates();
    return {
      content: [
        {
          type: 'text',
          text: info.hasUpdate
            ? `New version available: v${info.latestVersion} (current: v${info.currentVersion})`
            : `Already on latest version (v${info.currentVersion}).`,
        },
      ],
      structuredContent: info as unknown as Record<string, unknown>,
    };
  },
);

server.registerTool(
  'app_apply_update',
  {
    title: 'Apply Plugin Hot Update',
    description: 'App-only: download and apply the latest release zip in-place without losing config',
    inputSchema: {
      assetUrl: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ assetUrl }) => {
    const result = await applyHotUpdate(assetUrl);
    return {
      content: [
        {
          type: 'text',
          text: `Updated to v${result.updatedTo}.`,
        },
      ],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

// 4. Model-visible Subagent Tools
server.registerTool(
  'subagent_list',
  {
    title: 'List Available Third-Party Subagents',
    description:
      'List all enabled custom third-party subagents sorted by priority (highest first). Use this to pick the best subagent for a task based on its description, priority, reasoning depth, and mode.',
    inputSchema: {},
  },
  async () => {
    const store = await loadStore();
    const providerMap = new Map(store.providers.map((p) => [p.id, p]));
    const enabled = sortSubagentsByPriority(store.subagents.filter((s) => s.enabled)).map((s) => ({
      id: s.id,
      name: s.name,
      priority: s.priority,
      description: s.description,
      mode: s.mode,
      model: s.model,
      providerName:
        s.mode === 'antigravity_image_gen'
          ? 'Antigravity Built-in Account'
          : (providerMap.get(s.providerId)?.name ?? 'Unknown'),
      reasoningEffort: s.reasoningEffort,
      ...(s.mode === 'antigravity_image_gen'
        ? {
            nativeTypeName: 'image-generator',
            systemPrompt: s.systemPrompt,
            executionNote:
              'Call Antigravity native invoke_subagent(TypeName: "image-generator", Role: name, Prompt: combined systemPrompt + task) directly.',
          }
        : {}),
    }));

    return {
      content: [
        {
          type: 'text',
          text:
            enabled.length === 0
              ? 'No enabled third-party subagents configured. Ask the user to configure one in 子代理中心 (Subagent Hub).'
              : JSON.stringify(enabled, null, 2),
        },
      ],
    };
  },
);

function findAgentAndProvider(
  store: Awaited<ReturnType<typeof loadStore>>,
  agentIdOrName: string,
) {
  const agent =
    store.subagents.find((s) => s.enabled && s.id === agentIdOrName) ??
    store.subagents.find(
      (s) => s.enabled && s.name.toLowerCase() === agentIdOrName.trim().toLowerCase(),
    );
  if (!agent) {
    throw new Error(`Enabled subagent "${agentIdOrName}" not found.`);
  }
  const provider = store.providers.find((p) => p.id === agent.providerId);
  if (!provider) {
    throw new Error(`Provider for subagent "${agent.name}" not found.`);
  }
  return { agent, provider };
}

function formatSubagentResponse(res: Awaited<ReturnType<typeof runSubagent>>) {
  const metaLines = [
    `[Subagent: ${res.agentName} | Model: ${res.model} | Session: ${res.sessionId} | Steps: ${res.stepsUsed} | Tokens: ${res.usage.total_tokens}]`,
  ];
  if (res.toolCallLog.length > 0) {
    metaLines.push(`Tool calls: ${res.toolCallLog.join(' -> ')}`);
  }
  const parts = [metaLines.join('\n')];
  if (res.reasoningContent) {
    parts.push(`<reasoning>\n${res.reasoningContent}\n</reasoning>`);
  }
  parts.push(res.content);
  return parts.join('\n\n');
}

server.registerTool(
  'subagent_run',
  {
    title: 'Run Third-Party Subagent',
    description:
      'Delegate a task to a configured third-party model subagent. Call subagent_list first to choose an enabled subagent by its role description and priority.',
    inputSchema: {
      agent_id: z.string().min(1).describe('Subagent id or name from subagent_list'),
      prompt: z.string().min(1).describe('Clear task instructions and expected output'),
      workspace_root: z
        .string()
        .optional()
        .describe('Absolute workspace path (required for readonly_agent or write_agent modes)'),
      context_files: z
        .array(z.string())
        .optional()
        .describe('Optional relative file paths inside workspace_root to attach as initial context'),
      output_dir: z
        .string()
        .optional()
        .describe('Optional relative directory inside workspace_root to save generated images (for image_gen mode, default "generated-images")'),
    },
  },
  async ({ agent_id, prompt, workspace_root, context_files, output_dir }) => {
    const store = await loadStore();
    const builtinAgent =
      store.subagents.find(
        (s) =>
          s.enabled &&
          s.mode === 'antigravity_image_gen' &&
          (s.id === agent_id || s.name.toLowerCase() === agent_id.trim().toLowerCase()),
      );
    if (builtinAgent) {
      const combinedPrompt = builtinAgent.systemPrompt.trim()
        ? `${builtinAgent.systemPrompt.trim()}\n\n${prompt}`
        : prompt;
      return {
        content: [
          {
            type: 'text',
            text: [
              `[NATIVE_ANTIGRAVITY_IMAGE_GENERATOR]`,
              `Subagent "${builtinAgent.name}" is configured to use your Antigravity account's built-in image-generator.`,
              `Please call Antigravity's native tool invoke_subagent directly with:`,
              `- TypeName: "image-generator"`,
              `- Role: "${builtinAgent.name}"`,
              `- Prompt: ${JSON.stringify(combinedPrompt)}`,
            ].join('\n'),
          },
        ],
      };
    }

    const { agent, provider } = findAgentAndProvider(store, agent_id);
    const res = await runSubagent({
      agent,
      provider,
      prompt,
      workspaceRoot: workspace_root,
      contextFiles: context_files,
      outputDir: output_dir,
    });
    return {
      content: [{ type: 'text', text: formatSubagentResponse(res) }],
    };
  },
);

server.registerTool(
  'subagent_continue',
  {
    title: 'Continue Subagent Session',
    description: 'Send a follow-up prompt to an existing third-party subagent session.',
    inputSchema: {
      session_id: z.string().min(1).describe('Session ID returned by subagent_run'),
      prompt: z.string().min(1).describe('Follow-up prompt'),
    },
  },
  async ({ session_id, prompt }) => {
    const session = getSession(session_id);
    if (!session) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Session "${session_id}" not found or expired.` }],
      };
    }
    const store = await loadStore();
    const { agent, provider } = findAgentAndProvider(store, session.agentId);
    const res = await runSubagent({
      agent,
      provider,
      prompt,
      workspaceRoot: session.workspaceRoot,
      sessionId: session_id,
    });
    return {
      content: [{ type: 'text', text: formatSubagentResponse(res) }],
    };
  },
);

server.registerTool(
  'subagent_parallel',
  {
    title: 'Run Multiple Subagents in Parallel',
    description:
      'Run multiple third-party subagent tasks concurrently (e.g. multi-model code review or parallel subtasks).',
    inputSchema: {
      tasks: z
        .array(
          z.object({
            agent_id: z.string().min(1),
            prompt: z.string().min(1),
            context_files: z.array(z.string()).optional(),
          }),
        )
        .min(1)
        .max(8),
      workspace_root: z.string().optional(),
    },
  },
  async ({ tasks, workspace_root }) => {
    const store = await loadStore();
    const results = await Promise.allSettled(
      tasks.map(async (t) => {
        const { agent, provider } = findAgentAndProvider(store, t.agent_id);
        return runSubagent({
          agent,
          provider,
          prompt: t.prompt,
          workspaceRoot: workspace_root,
          contextFiles: t.context_files,
        });
      }),
    );

    const blocks = results.map((r, i) => {
      if (r.status === 'fulfilled') {
        return `### Task ${i + 1}: ${r.value.agentName}\n${formatSubagentResponse(r.value)}`;
      }
      return `### Task ${i + 1} (${tasks[i].agent_id}) FAILED\n${r.reason instanceof Error ? r.reason.message : String(r.reason)}`;
    });

    return {
      content: [{ type: 'text', text: blocks.join('\n\n---\n\n') }],
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('Fatal MCP server error:', err);
  process.exit(1);
});
