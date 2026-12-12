import { exec } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SubagentMode, ToolDefinition } from './types.js';

const execAsync = promisify(exec);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__']);

function resolveSafePath(workspaceRoot: string, relPath = '.'): string {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, relPath);
  const rel = path.relative(root, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Access denied: path "${relPath}" is outside workspace root.`);
  }
  return resolved;
}

const READONLY_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and subdirectories in a relative path inside the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative directory path (default ".")' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file in the workspace. Use start_line and end_line for large files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
          start_line: { type: 'number', description: '1-based start line (optional)' },
          end_line: { type: 'number', description: '1-based end line (optional)' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep_search',
      description: 'Search for a text or regex pattern across files in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Text or regex pattern to search' },
          path: { type: 'string', description: 'Relative subdirectory to search (default ".")' },
        },
        required: ['pattern'],
      },
    },
  },
];

const WRITE_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file inside the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
          content: { type: 'string', description: 'Full file content' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command inside the workspace root (30s timeout).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command to execute' },
        },
        required: ['command'],
      },
    },
  },
];

export function getToolDefinitions(mode: SubagentMode): ToolDefinition[] {
  if (mode === 'chat') return [];
  if (mode === 'readonly_agent') return READONLY_TOOLS;
  return [...READONLY_TOOLS, ...WRITE_TOOLS];
}

async function handleListDir(workspaceRoot: string, relPath = '.'): Promise<string> {
  const dir = resolveSafePath(workspaceRoot, relPath);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const lines = entries
    .slice(0, 200)
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  if (entries.length > 200) {
    lines.push(`... (${entries.length - 200} more entries omitted)`);
  }
  return lines.join('\n') || '(empty directory)';
}

export async function handleReadFile(
  workspaceRoot: string,
  relPath: string,
  startLine?: number,
  endLine?: number,
): Promise<string> {
  const file = resolveSafePath(workspaceRoot, relPath);
  const raw = await fs.readFile(file, 'utf8');
  const lines = raw.split(/\r?\n/);
  const start = Math.max(1, startLine ?? 1);
  const end = Math.min(lines.length, endLine ?? Math.min(lines.length, start + 399));
  const slice = lines.slice(start - 1, end);
  const numbered = slice.map((line, i) => `${start + i}: ${line}`).join('\n');
  const truncated = numbered.slice(0, 20_000);
  return `File: ${relPath} (lines ${start}-${end} of ${lines.length})\n${truncated}`;
}

async function handleGrepSearch(
  workspaceRoot: string,
  pattern: string,
  relPath = '.',
): Promise<string> {
  const startDir = resolveSafePath(workspaceRoot, relPath);
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, 'i');
  } catch {
    regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }

  const matches: string[] = [];
  async function walk(dir: string) {
    if (matches.length >= 50) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (matches.length >= 50) break;
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const stat = await fs.stat(full).catch(() => null);
        if (!stat || stat.size > 512 * 1024) continue;
        const content = await fs.readFile(full, 'utf8').catch(() => null);
        if (!content || content.includes('\0')) continue;
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i])) {
            const rel = path.relative(workspaceRoot, full);
            matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
            if (matches.length >= 50) break;
          }
        }
      }
    }
  }

  await walk(startDir);
  return matches.length > 0 ? matches.join('\n') : 'No matches found.';
}

export async function executeWorkspaceTool(
  mode: SubagentMode,
  workspaceRoot: string | undefined,
  toolName: string,
  rawArgs: string,
): Promise<string> {
  if (!workspaceRoot) {
    return 'Error: workspace_root is required to use workspace tools.';
  }
  let args: Record<string, unknown> = {};
  try {
    args = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
  } catch {
    return `Error: invalid JSON arguments for ${toolName}`;
  }

  try {
    switch (toolName) {
      case 'list_dir':
        return await handleListDir(workspaceRoot, String(args.path ?? '.'));
      case 'read_file':
        return await handleReadFile(
          workspaceRoot,
          String(args.path ?? ''),
          typeof args.start_line === 'number' ? args.start_line : undefined,
          typeof args.end_line === 'number' ? args.end_line : undefined,
        );
      case 'grep_search':
        return await handleGrepSearch(
          workspaceRoot,
          String(args.pattern ?? ''),
          String(args.path ?? '.'),
        );
      case 'write_file': {
        if (mode !== 'write_agent') {
          return 'Error: write_file is disabled in readonly mode.';
        }
        const file = resolveSafePath(workspaceRoot, String(args.path ?? ''));
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, String(args.content ?? ''), 'utf8');
        return `Successfully wrote ${String(args.path ?? '')}`;
      }
      case 'run_command': {
        if (mode !== 'write_agent') {
          return 'Error: run_command is disabled in readonly mode.';
        }
        const { stdout, stderr } = await execAsync(String(args.command ?? ''), {
          cwd: path.resolve(workspaceRoot),
          timeout: 30_000,
          maxBuffer: 512 * 1024,
        });
        const combined = `${stdout}${stderr ? `\nSTDERR:\n${stderr}` : ''}`.trim();
        return combined.slice(0, 8000) || '(command exited 0 with no output)';
      }
      default:
        return `Error: unknown tool "${toolName}"`;
    }
  } catch (err: unknown) {
    return `Tool error: ${err instanceof Error ? err.message : String(err)}`;
  }
}
