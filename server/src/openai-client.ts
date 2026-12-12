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

export interface ImageGenerationParams {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size?: string;
  quality?: string;
  n?: number;
  extraBodyJson?: string;
  timeoutMs?: number;
}

export interface GeneratedImageItem {
  buffer: Buffer;
  mimeType: string;
  revisedPrompt?: string;
  sourceUrl?: string;
}

export async function createImageGeneration(
  params: ImageGenerationParams,
): Promise<GeneratedImageItem[]> {
  const base = normalizeBaseUrl(params.baseUrl);
  const url = `${base}/images/generations`;

  const body: Record<string, unknown> = {
    model: params.model,
    prompt: params.prompt,
    n: params.n ?? 1,
  };
  if (params.size && params.size !== 'auto') {
    body.size = params.size;
  }
  if (params.quality && params.quality !== 'auto') {
    body.quality = params.quality;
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
    throw new Error(`Image API error (${res.status}): ${text.slice(0, 600)}`);
  }

  const json = (await res.json()) as {
    data?: Array<{
      b64_json?: string;
      url?: string;
      revised_prompt?: string;
    }>;
  };

  const items = json.data ?? [];
  if (items.length === 0) {
    throw new Error('Image API returned empty data array');
  }

  const results: GeneratedImageItem[] = [];
  for (const item of items) {
    if (item.b64_json) {
      results.push({
        buffer: Buffer.from(item.b64_json, 'base64'),
        mimeType: 'image/png',
        revisedPrompt: item.revised_prompt,
      });
    } else if (item.url) {
      const imgRes = await fetch(item.url, { signal: AbortSignal.timeout(60_000) });
      if (!imgRes.ok) {
        throw new Error(`Failed to download generated image (${imgRes.status})`);
      }
      const mimeType = imgRes.headers.get('content-type')?.split(';')[0] || 'image/png';
      results.push({
        buffer: Buffer.from(await imgRes.arrayBuffer()),
        mimeType,
        revisedPrompt: item.revised_prompt,
        sourceUrl: item.url,
      });
    }
  }

  return results;
}
