import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createChatCompletion, createImageGeneration } from './openai-client.js';
import { DATA_DIR } from './store.js';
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
  outputDir?: string;
  includeDataUrl?: boolean;
  sessionId?: string;
}

export interface GeneratedImageResult {
  filePath: string;
  mimeType: string;
  revisedPrompt?: string;
  dataUrl?: string;
}

export interface RunSubagentOutput {
  sessionId: string;
  agentId: string;
  agentName: string;
  model: string;
  content: string;
  reasoningContent?: string;
  generatedImages?: GeneratedImageResult[];
  stepsUsed: number;
  toolCallLog: string[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

function resolveImageOutputDir(workspaceRoot: string | undefined, outputDir?: string): string {
  const rel = (outputDir?.trim() || 'generated-images').replace(/^[/\\]+/, '');
  if (!workspaceRoot) {
    return path.join(DATA_DIR, 'generated-images');
  }
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, rel);
  const diff = path.relative(root, resolved);
  if (diff.startsWith('..') || path.isAbsolute(diff)) {
    throw new Error(`Access denied: output_dir "${outputDir}" is outside workspace root.`);
  }
  return resolved;
}

export async function runSubagent(input: RunSubagentInput): Promise<RunSubagentOutput> {
  const { agent, provider, prompt, workspaceRoot, contextFiles } = input;
  const sessionId = input.sessionId ?? crypto.randomUUID();

  if (agent.mode === 'image_gen') {
    const finalPrompt = agent.systemPrompt.trim()
      ? `${agent.systemPrompt.trim()}\n\n${prompt}`
      : prompt;
    const rawImages = await createImageGeneration({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      model: agent.model,
      prompt: finalPrompt,
      size: agent.imageSize,
      quality: agent.imageQuality,
      extraBodyJson: agent.extraBodyJson,
    });

    const outDir = resolveImageOutputDir(workspaceRoot, input.outputDir);
    await fs.mkdir(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const generatedImages: GeneratedImageResult[] = [];

    for (let i = 0; i < rawImages.length; i++) {
      const item = rawImages[i];
      const ext = item.mimeType.includes('jpeg') || item.mimeType.includes('jpg')
        ? 'jpg'
        : item.mimeType.includes('webp')
          ? 'webp'
          : 'png';
      const fileName = `img-${stamp}-${i + 1}.${ext}`;
      const filePath = path.join(outDir, fileName);
      await fs.writeFile(filePath, item.buffer);
      generatedImages.push({
        filePath,
        mimeType: item.mimeType,
        revisedPrompt: item.revisedPrompt,
        dataUrl: input.includeDataUrl
          ? `data:${item.mimeType};base64,${item.buffer.toString('base64')}`
          : undefined,
      });
    }

    const summaryLines = generatedImages.map(
      (img, idx) =>
        `Image ${idx + 1}: ${img.filePath}${img.revisedPrompt ? `\nRevised prompt: ${img.revisedPrompt}` : ''}`,
    );

    return {
      sessionId,
      agentId: agent.id,
      agentName: agent.name,
      model: agent.model,
      content: summaryLines.join('\n\n'),
      generatedImages,
      stepsUsed: 1,
      toolCallLog: [],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
  }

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
