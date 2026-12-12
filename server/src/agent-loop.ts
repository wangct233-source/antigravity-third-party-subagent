import crypto from 'node:crypto';
import { createChatCompletion } from './openai-client.js';
import type { ChatMessage, ProviderConfig, SubagentConfig } from './types.js';
import {
  executeWorkspaceTool,
  getToolDefinitions,
  handleReadFile,
} from './workspace-tools.js';

interface SessionState {
  id: string;
  agentId: string;
  workspaceRoot?: string;
  messages: ChatMessage[];
  updatedAt: number;
}

const sessions = new Map<string, SessionState>();
const MAX_SESSIONS = 50;

function saveSession(state: SessionState): void {
  if (sessions.size >= MAX_SESSIONS && !sessions.has(state.id)) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey) sessions.delete(oldestKey);
  }
  sessions.delete(state.id);
  sessions.set(state.id, state);
}

export function getSession(sessionId: string): SessionState | undefined {
  return sessions.get(sessionId);
}

export interface RunSubagentInput {
  agent: SubagentConfig;
  provider: ProviderConfig;
  prompt: string;
  workspaceRoot?: string;
  contextFiles?: string[];
  sessionId?: string;
}

export interface RunSubagentOutput {
  sessionId: string;
  agentId: string;
  agentName: string;
  model: string;
  content: string;
  reasoningContent?: string;
  stepsUsed: number;
  toolCallLog: string[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export async function runSubagent(input: RunSubagentInput): Promise<RunSubagentOutput> {
  const { agent, provider, prompt, workspaceRoot, contextFiles } = input;
  const sessionId = input.sessionId ?? crypto.randomUUID();
  const existing = input.sessionId ? sessions.get(input.sessionId) : undefined;

  let messages: ChatMessage[];
  if (existing) {
    messages = [...existing.messages];
  } else {
    const sysParts: string[] = [];
    if (agent.systemPrompt.trim()) {
      sysParts.push(agent.systemPrompt.trim());
    }
    if (agent.mode !== 'chat' && workspaceRoot) {
      sysParts.push(
        `You are operating as a subagent in workspace "${workspaceRoot}". Use the provided tools when you need to inspect files. Return a clear, concise final answer.`,
      );
    }
    messages = sysParts.length > 0 ? [{ role: 'system', content: sysParts.join('\n\n') }] : [];
  }

  let userPrompt = prompt;
  if (contextFiles && contextFiles.length > 0 && workspaceRoot) {
    const snippets: string[] = [];
    for (const file of contextFiles.slice(0, 10)) {
      try {
        const text = await handleReadFile(workspaceRoot, file);
        snippets.push(text);
      } catch (err: unknown) {
        snippets.push(`File ${file}: (failed to read: ${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (snippets.length > 0) {
      userPrompt = `${prompt}\n\n--- Attached Context Files ---\n${snippets.join('\n\n')}`;
    }
  }

  messages.push({ role: 'user', content: userPrompt });

  const tools = workspaceRoot ? getToolDefinitions(agent.mode) : [];
  const maxSteps = agent.mode === 'chat' || tools.length === 0 ? 1 : Math.max(1, agent.maxSteps || 10);

  let stepsUsed = 0;
  let finalContent = '';
  let lastReasoning: string | undefined;
  const toolCallLog: string[] = [];
  const totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  for (let step = 0; step < maxSteps; step++) {
    stepsUsed++;
    const result = await createChatCompletion({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      model: agent.model,
      messages,
      tools: tools.length > 0 ? tools : undefined,
      reasoningEffort: agent.reasoningEffort,
      extraBodyJson: agent.extraBodyJson,
      temperature: agent.temperature,
    });

    if (result.usage) {
      totalUsage.prompt_tokens += result.usage.prompt_tokens ?? 0;
      totalUsage.completion_tokens += result.usage.completion_tokens ?? 0;
      totalUsage.total_tokens += result.usage.total_tokens ?? 0;
    }
    if (result.reasoningContent) {
      lastReasoning = result.reasoningContent;
    }

    if (result.toolCalls.length === 0 || tools.length === 0) {
      finalContent = result.content;
      messages.push({ role: 'assistant', content: result.content });
      break;
    }

    messages.push({
      role: 'assistant',
      content: result.content || null,
      tool_calls: result.toolCalls,
    });

    for (const tc of result.toolCalls) {
      toolCallLog.push(`${tc.function.name}(${tc.function.arguments.slice(0, 120)})`);
      const toolOutput = await executeWorkspaceTool(
        agent.mode,
        workspaceRoot,
        tc.function.name,
        tc.function.arguments,
      );
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        name: tc.function.name,
        content: toolOutput,
      });
    }

    if (step === maxSteps - 1) {
      finalContent =
        result.content ||
        `Subagent reached maxSteps (${maxSteps}) while executing tools. Partial tool calls: ${toolCallLog.join(', ')}`;
    }
  }

  saveSession({
    id: sessionId,
    agentId: agent.id,
    workspaceRoot: workspaceRoot ?? existing?.workspaceRoot,
    messages,
    updatedAt: Date.now(),
  });

  return {
    sessionId,
    agentId: agent.id,
    agentName: agent.name,
    model: agent.model,
    content: finalContent,
    reasoningContent: lastReasoning,
    stepsUsed,
    toolCallLog,
    usage: totalUsage,
  };
}
