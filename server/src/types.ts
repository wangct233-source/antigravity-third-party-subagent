export type ReasoningEffort =
  | 'default'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh';

export type SubagentMode =
  | 'chat'
  | 'readonly_agent'
  | 'write_agent'
  | 'image_gen'
  | 'antigravity_image_gen';

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  cachedModels?: string[];
  lastFetchedAt?: string;
}

export interface SubagentConfig {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  providerId: string;
  model: string;
  priority: number;
  reasoningEffort: ReasoningEffort;
  extraBodyJson?: string;
  mode: SubagentMode;
  maxSteps: number;
  temperature?: number;
  imageSize?: string;
  imageQuality?: string;
  enabled: boolean;
}

export interface StoreData {
  providers: ProviderConfig[];
  subagents: SubagentConfig[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}
