import type { ChatMessage, ReasoningEffort, ToolCall, ToolDefinition } from './types.js';

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function buildHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey.trim()) {
    headers['Authorization'] = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

export async function fetchSupportedModels(
  baseUrl: string,
  apiKey: string,
): Promise<string[]> {
  const base = normalizeBaseUrl(baseUrl);
  const candidates = [`${base}/models`];
  if (!/\/v\d+$/i.test(base)) {
    candidates.push(`${base}/v1/models`);
  }

  let lastError = 'Unknown error';
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: buildHeaders(apiKey),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        lastError = `HTTP ${res.status} from ${url}: ${text.slice(0, 300)}`;
        if (res.status === 404 && candidates.length > 1) {
          continue;
        }
        throw new Error(lastError);
      }
      const json = (await res.json()) as {
        data?: Array<{ id?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const items = json.data ?? json.models ?? [];
      const ids = new Set<string>();
      for (const item of items) {
        const id = item.id ?? (item as { name?: string }).name;
        if (typeof id === 'string' && id.trim()) {
          ids.add(id.trim());
        }
      }
      return Array.from(ids).sort((a, b) => a.localeCompare(b));
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(lastError);
}

export interface ChatCompletionParams {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  reasoningEffort?: ReasoningEffort;
  extraBodyJson?: string;
  temperature?: number;
  timeoutMs?: number;
}

export interface ChatCompletionResult {
  content: string;
  reasoningContent?: string;
  toolCalls: ToolCall[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

export async function createChatCompletion(
  params: ChatCompletionParams,
): Promise<ChatCompletionResult> {
  const base = normalizeBaseUrl(params.baseUrl);
  const url = `${base}/chat/completions`;

  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
  };

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
  }
  if (typeof params.temperature === 'number' && !Number.isNaN(params.temperature)) {
    body.temperature = params.temperature;
  }
  if (params.reasoningEffort && params.reasoningEffort !== 'default') {
    body.reasoning_effort = params.reasoningEffort;
  }
  if (params.extraBodyJson && params.extraBodyJson.trim()) {
    let extra: unknown;
    try {
      extra = JSON.parse(params.extraBodyJson);
    } catch (err: unknown) {
      throw new Error(
        `Invalid extraBodyJson: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
      Object.assign(body, extra);
    }
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(params.apiKey),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(params.timeoutMs ?? 120_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API error (${res.status}): ${text.slice(0, 600)}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        reasoning_content?: string | null;
        reasoning?: string | null;
        tool_calls?: ToolCall[];
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };

  const msg = json.choices?.[0]?.message;
  if (!msg) {
    throw new Error('API returned empty choices');
  }

  return {
    content: msg.content ?? '',
    reasoningContent: msg.reasoning_content ?? msg.reasoning ?? undefined,
    toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
    usage: json.usage,
  };
}
