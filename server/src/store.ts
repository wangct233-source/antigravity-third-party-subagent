import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ProviderConfig, StoreData, SubagentConfig } from './types.js';

function resolveDataDir(): string {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--data_dir=')) {
      const val = arg.slice('--data_dir='.length).trim();
      if (val) return val;
    }
  }
  return path.join(os.homedir(), '.gemini', 'config', 'third-party-subagent-data');
}

export const DATA_DIR = resolveDataDir();
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const DEFAULT_DATA: StoreData = {
  providers: [],
  subagents: [],
};

export async function loadStore(): Promise<StoreData> {
  try {
    const raw = await fs.readFile(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    return {
      providers: Array.isArray(parsed.providers) ? parsed.providers : [],
      subagents: Array.isArray(parsed.subagents) ? parsed.subagents : [],
    };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { providers: [], subagents: [] };
    }
    throw err;
  }
}

export async function saveStore(data: StoreData): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmpFile = `${CONFIG_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpFile, CONFIG_FILE);
}

export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function sanitizeProviderForUi(p: ProviderConfig) {
  return {
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    apiKeyMasked: maskApiKey(p.apiKey),
    hasApiKey: Boolean(p.apiKey.trim()),
    cachedModels: p.cachedModels ?? [],
    lastFetchedAt: p.lastFetchedAt,
  };
}

export function sortSubagentsByPriority(subagents: SubagentConfig[]): SubagentConfig[] {
  return [...subagents].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}
