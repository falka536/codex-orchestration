import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCodexRunner } from '../src/codex-runner.mjs';

const target = resolve(process.argv[2] || '../sample-game-app');
const runDir = resolve('runs', `connection-${randomUUID()}`);
await mkdir(runDir, { recursive: true });
console.log(`Logs: ${runDir}`);
try {
  const run = createCodexRunner({ target, runDir, timeoutMs: 45000 });
  const response = await run('leader', {
    phase: 'planning',
    conversation: [{ role: 'user', content: '読み取り専用の接続確認です。ファイル変更・コマンド実行なしで挨拶だけ返してください。decision=clarify、specificationは空文字列にしてください。' }]
  });
  console.log(JSON.stringify(response, null, 2));
} catch (error) { console.error(error.message); process.exitCode = 1; }
