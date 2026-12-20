import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createCodexRunner } from '../src/codex-runner.mjs';
import { orchestrate } from '../src/orchestrator.mjs';
import { findCodexExecutable } from '../src/executable.mjs';
import { loadConfig } from '../src/config.mjs';

// Real AI calls. Changes are restricted to a new disposable repository in .local.
async function main() {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === '--config')) throw new Error('Usage: npm run smoke:ai -- [--config <json>]');
  const config = await loadConfig(args[1]);
  const executable = await findCodexExecutable();
  console.log(`Codex: ${executable}`);
  const id = randomUUID();
  const target = resolve('.local', `smoke-${id}`);
  const runDir = resolve('runs', `smoke-${id}`);
  await mkdir(join(target, '.agents', 'skills', 'smoke-test'), { recursive: true });
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, 'config.json'), JSON.stringify(config, null, 2));
  await writeFile(join(target, 'AGENTS.md'), '# Smoke guidance\n全ての応答のsummaryにSMOKE_GUIDANCEを含める。外部変更・インストール・commit・pushは禁止。\n');
  await writeFile(join(target, '.agents', 'skills', 'smoke-test', 'SKILL.md'), '---\nname: smoke-test\ndescription: Run the smoke fixture tests and report the result.\n---\nテストはnode --testで実行する。応答summaryにSMOKE_SKILLを含める。成功を推測せず実際の結果を報告する。\n');
  const git = spawnSync('git', ['init', '--quiet', target], { encoding: 'utf8', windowsHide: true });
  if (git.error || git.status !== 0) throw new Error(git.error?.message || git.stderr);
  console.log(`Fixture: ${target}\nLogs: ${runDir}`);
  const specification = 'Node.js 18の依存パッケージなしの小さなライブラリを作る。add.mjsから名前付き関数add(a,b)をexportし数値の和を返す。受け入れ条件: 2+3=5、-2+1=-1、0.5+0.25=0.75。テスターはnode:testでこの3条件のUTを作りnode --testを実行する。レビュアーは未追跡ファイルも含めコードとUTを確認する。仕様追加不要。';
  await writeFile(join(runDir, 'specification.md'), specification);
  const testerSettings = config.roles.tester ?? {};
  const roles = { ...config.roles, tester: { ...testerSettings, skills: [...new Set([...(testerSettings.skills ?? []), 'smoke-test'])] } };
  const run = createCodexRunner({ target, runDir, executable, timeoutMs: config.timeoutMs, roles });
  const state = await orchestrate({ specification, run, runDir, maxRounds: config.maxRounds, stages: config.stages });
  const guidance = state.history.length > 0 && state.history.every(entry => entry.result.summary.includes('SMOKE_GUIDANCE'));
  const testerResults = state.history.filter(entry => entry.role === 'tester');
  const skill = testerResults.length > 0 && testerResults.every(entry => entry.result.summary.includes('SMOKE_SKILL'));
  console.log(JSON.stringify({ status: state.status, round: state.round, repositoryGuidanceObserved: guidance, explicitSkillObserved: skill }, null, 2));
  if (state.status !== 'completed' || !guidance || !skill) process.exitCode = 2;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
