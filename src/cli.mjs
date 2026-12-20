import { mkdir, writeFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { randomUUID } from 'node:crypto';
import { createCodexRunner } from './codex-runner.mjs';
import { createDemoRunner } from './demo-runner.mjs';
import { orchestrate } from './orchestrator.mjs';
import { loadConfig } from './config.mjs';

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('node src/cli.mjs --target <repository> [--config <json>]\nnode src/cli.mjs --demo [--config <json>]\nPlanning: chat with leader; /run confirms specification; /quit cancels.');
    return;
  }
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!['--demo', '--target', '--config'].includes(flag) || flag in options) throw new Error('Use --help for usage');
    options[flag] = flag === '--demo' ? true : args[++i];
    if (!options[flag] || (typeof options[flag] === 'string' && options[flag].startsWith('--'))) throw new Error(`Missing value: ${flag}`);
  }
  const demo = Boolean(options['--demo']);
  if (demo === Boolean(options['--target'])) throw new Error('Choose --demo or --target');
  const config = await loadConfig(options['--config']);
  const target = demo ? null : resolve(options['--target']);
  if (target && !(await stat(target)).isDirectory()) throw new Error('Target must be a directory');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const runDir = join(root, 'runs', `${demo ? 'demo-' : ''}${randomUUID()}`);
  await mkdir(runDir, { recursive: true });
  console.log(`Logs: ${runDir}`);
  await writeFile(join(runDir, 'config.json'), JSON.stringify(config, null, 2));
  let specification;
  let run;
  if (demo) {
    console.log('DEMO: AI・実装・実テストは動かさず、固定応答で進行を確認します。');
    specification = 'DEMO fixture: implement → test → review → revise → complete';
    run = createDemoRunner();
  } else {
    run = createCodexRunner({ target, runDir, timeoutMs: config.timeoutMs, roles: config.roles });
    const terminal = createInterface({ input: stdin, output: stdout });
    const conversation = [];
    let draft = '';
    console.log(`Target: ${target}\nリーダーへの依頼を入力してください。/runで仕様を確定して開始、/quitで中止。`);
    try {
      while (true) {
        const message = (await terminal.question('you> ')).trim();
        if (message === '/quit') return;
        if (message === '/run') {
          if (!draft) { console.log('先にリーダーと仕様を整理してください。'); continue; }
          specification = draft;
          break;
        }
        if (!message) continue;
        draft = '';
        conversation.push({ role: 'user', content: message });
        await writeFile(join(runDir, 'conversation.json'), JSON.stringify(conversation, null, 2));
        const response = await run('leader', { phase: 'planning', conversation });
        conversation.push({ role: 'leader', content: response });
        await writeFile(join(runDir, 'conversation.json'), JSON.stringify(conversation, null, 2));
        console.log(`leader> ${response.summary}`);
        if (response.status === 'blocked' || response.decision === 'consult') return;
        if (!['ready', 'clarify'].includes(response.decision)) throw new Error('Invalid planning decision');
        if (response.status === 'completed' && response.decision === 'ready' && response.specification.trim()) {
          draft = response.specification;
          console.log(`\n--- 仕様案 ---\n${draft}\n--- /runで開始 ---`);
        }
      }
    } finally { terminal.close(); }
  }
  await writeFile(join(runDir, 'specification.md'), specification);
  const state = await orchestrate({ specification, run, runDir, maxRounds: config.maxRounds, stages: config.stages });
  console.log(`${state.status}: ${state.summary}`);
  if (state.status !== 'completed') process.exitCode = 2;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
