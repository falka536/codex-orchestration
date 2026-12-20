import { writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCodexRunner } from '../src/codex-runner.mjs';
import { createTask } from '../src/task.mjs';
import { saveDraft, approveSpecification } from '../src/specification.mjs';
import { renderReport } from '../src/reporting.mjs';

const target = resolve(process.argv[2] || '../sample-game-app');
const { taskName, runDir, specPath } = await createTask(fileURLToPath(new URL('../', import.meta.url)), { name: 'connection' });
const instruction = '読み取り専用の接続確認です。ファイル変更・コマンド実行なしで挨拶だけ返してください。decision=clarify、specificationは空文字列にしてください。';
await saveDraft(runDir, instruction, 1, specPath);
await approveSpecification(runDir, specPath);
const state = { taskName, status: 'running', stage: 'leader', round: 0, stages: ['leader'], history: [], summary: '接続確認中' };
console.log(`Logs: ${runDir}`);
try {
  const run = createCodexRunner({ target, runDir, timeoutMs: 45000 });
  const response = await run('leader', {
    phase: 'planning',
    conversation: [{ role: 'user', content: instruction }]
  });
  state.status = response.status === 'blocked' ? 'consult' : 'completed';
  state.summary = response.summary;
  state.history.push({ round: 0, role: 'leader', phase: 'planning', result: response });
  console.log(JSON.stringify(response, null, 2));
  if (state.status !== 'completed') process.exitCode = 2;
} catch (error) { state.status = 'failed'; state.summary = error.message; state.blockers = [error.message]; console.error(error.message); process.exitCode = 1; }
finally {
  await writeFile(join(runDir, 'state.json'), JSON.stringify(state, null, 2));
  await writeFile(join(runDir, 'status.md'), renderReport(state));
  await writeFile(join(runDir, 'final-report.md'), renderReport(state));
}
