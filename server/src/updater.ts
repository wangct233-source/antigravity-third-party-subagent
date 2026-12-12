import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, '../..');
const GITHUB_REPO = 'wangct233-source/antigravity-third-party-subagent';

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes: string;
  assetUrl?: string;
  assetName?: string;
}

export async function getCurrentVersion(): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version?.trim() || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const currentVersion = await getCurrentVersion();
  const apiUrl = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
  const res = await fetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'antigravity-third-party-subagent-updater',
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub API error (${res.status}): ${text.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    tag_name?: string;
    html_url?: string;
    body?: string;
    assets?: Array<{ name?: string; browser_download_url?: string }>;
  };

  const latestVersion = (json.tag_name ?? '0.0.0').replace(/^v/i, '').trim();
  const zipAsset = json.assets?.find((a) => a.name?.endsWith('.zip') && a.browser_download_url);

  return {
    currentVersion,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    releaseUrl: json.html_url ?? `https://github.com/${GITHUB_REPO}/releases`,
    releaseNotes: json.body ?? '',
    assetUrl: zipAsset?.browser_download_url,
    assetName: zipAsset?.name,
  };
}

async function copyDirOverwrite(srcDir: string, destDir: string): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'config.json') {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirOverwrite(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function extractZip(zipPath: string, destDir: string): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  if (process.platform === 'win32') {
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
      ],
      { timeout: 30_000 },
    );
  } else {
    await execFileAsync('unzip', ['-o', zipPath, '-d', destDir], { timeout: 30_000 });
  }
}

export async function applyHotUpdate(assetUrl?: string): Promise<{
  updatedTo: string;
  restartedMcp: boolean;
}> {
  let targetUrl = assetUrl;
  let targetVersion = '';
  if (!targetUrl) {
    const check = await checkForUpdates();
    targetUrl = check.assetUrl;
    targetVersion = check.latestVersion;
  }
  if (!targetUrl) {
    throw new Error('No downloadable release .zip asset found.');
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-subagent-update-'));
  const zipPath = path.join(tmpDir, 'release.zip');
  const extractDir = path.join(tmpDir, 'extracted');

  try {
    const res = await fetch(targetUrl, {
      headers: { 'User-Agent': 'antigravity-third-party-subagent-updater' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      throw new Error(`Failed to download update (${res.status})`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(zipPath, buf);

    await extractZip(zipPath, extractDir);

    const extractedEntries = await fs.readdir(extractDir, { withFileTypes: true });
    let sourceRoot = extractDir;
    const nested = extractedEntries.find(
      (e) => e.isDirectory() && e.name === 'third-party-subagent',
    );
    if (nested) {
      sourceRoot = path.join(extractDir, nested.name);
    }

    await copyDirOverwrite(sourceRoot, PLUGIN_ROOT);
    const newVersion = await getCurrentVersion();

    let restartedMcp = false;
    const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
    const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
    if (lsAddr && csrfToken) {
      try {
        const rpcRes = await fetch(
          `http://${lsAddr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-codeium-csrf-token': csrfToken,
            },
            body: JSON.stringify({ serverName: 'third-party-subagent_subagent-hub' }),
            signal: AbortSignal.timeout(5_000),
          },
        );
        restartedMcp = rpcRes.ok;
      } catch {
        restartedMcp = false;
      }
    }

    return {
      updatedTo: newVersion || targetVersion,
      restartedMcp,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
