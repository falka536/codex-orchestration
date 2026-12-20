import { stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { delimiter, join, resolve } from 'node:path';

const execute = promisify(execFile);
async function isFile(path) {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

async function discoverWindowsApp(env) {
  const powershell = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Query only the current user's installed Codex package; no installation or settings changes.
  const command = "@(Get-AppxPackage -Name OpenAI.Codex | ForEach-Object { Join-Path $_.InstallLocation 'app\\resources\\codex.exe' }) | ConvertTo-Json -Compress";
  const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 10000, encoding: 'utf8', env
  });
  if (!stdout.trim()) return [];
  const paths = JSON.parse(stdout.trim());
  return Array.isArray(paths) ? paths : [paths];
}

export async function findCodexExecutable({
  explicit, env = process.env, platform = process.platform,
  exists = isFile, discoverApp = discoverWindowsApp
} = {}) {
  const override = explicit ?? env.CODEX_BIN;
  if (override) {
    if (platform === 'win32' && !override.toLowerCase().endsWith('.exe')) {
      throw new Error('CODEX_BINにはcodex.exeのパスを指定してください（.cmd/.ps1は非対応）。');
    }
    if (await exists(override)) return resolve(override);
    throw new Error(`Codex実行ファイルが見つかりません: ${override}。CODEX_BINを確認してください。`);
  }
  const separator = platform === 'win32' ? ';' : delimiter;
  for (const directory of (env.PATH || env.Path || '').split(separator).filter(Boolean)) {
    const candidate = join(directory.replace(/^"|"$/g, ''), platform === 'win32' ? 'codex.exe' : 'codex');
    if (await exists(candidate)) return candidate;
  }
  if (platform === 'win32') {
    let candidates = [];
    try { candidates = await discoverApp(env); } catch { /* Fall through to actionable error. */ }
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && await exists(candidate)) return candidate;
    }
  }
  throw new Error('Codex実行ファイルが見つかりません。CODEX_BINにcodex.exeの絶対パスを設定してください。WindowsではPATHと現在のユーザーのCodexアプリを確認しました。');
}
