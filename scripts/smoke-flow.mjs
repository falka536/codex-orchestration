import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCodexRunner } from '../src/codex-runner.mjs';
import { orchestrate } from '../src/orchestrator.mjs';
import { findCodexExecutable } from '../src/executable.mjs';
import { loadConfig } from '../src/config.mjs';
import { loadStartup } from '../src/startup.mjs';
import { fileURLToPath } from 'node:url';
import { createTask } from '../src/task.mjs';
import { saveDraft, approveSpecification } from '../src/specification.mjs';

// Real AI calls against a disposable repository inside the task folder.
async function main() {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === '--config')) throw new Error('Usage: npm run smoke:ai -- [--config <json>]');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const startup = await loadStartup(['--demo', ...args], { root });
  const config = await loadConfig(startup.configPath);
  const executable = await findCodexExecutable();
  console.log(`Codex: ${executable}`);
  const { taskName, taskDir, runDir, specPath } = await createTask(root, { name: 'smoke' });
  const target = join(taskDir, 'fixture');
  await mkdir(join(target, '.agents', 'skills', 'smoke-test'), { recursive: true });
  await writeFile(join(runDir, 'config.json'), JSON.stringify(config, null, 2));
  await writeFile(join(runDir, 'runtime.json'), JSON.stringify({ nodeVersion: process.version, nodeExecutable: process.execPath }, null, 2));
  await writeFile(join(target, 'AGENTS.md'), '# Smoke guidance\n全ての応答のsummaryにSMOKE_GUIDANCEを含める。外部変更・インストール・commit・pushは禁止。\n');
  await writeFile(join(target, '.agents', 'skills', 'smoke-test', 'SKILL.md'), '---\nname: smoke-test\ndescription: Run the smoke fixture tests and report the result.\n---\nテストはnode --testで実行する。応答summaryにSMOKE_SKILLを含める。成功を推測せず実際の結果を報告する。\n');
  const git = spawnSync('git', ['init', '--quiet', target], { encoding: 'utf8', windowsHide: true });
  if (git.error || git.status !== 0) throw new Error(git.error?.message || git.stderr);
  console.log(`Fixture: ${target}\nLogs: ${runDir}`);
  const specification = `このスモークを起動したNode.js ${process.version}（実行ファイル: ${process.execPath}）で動く、依存パッケージなしの小さなライブラリを作る。add.mjsから名前付き関数add(a,b)をexportし数値の和を返す。受け入れ条件: 2+3=5、-2+1=-1、0.5+0.25=0.75。テスターはnode:testでこの3条件のUTを作り、上記のNode実行ファイルで--versionと--testを実行して結果を報告する。既定のnodeが異なる場合も上記実行ファイルを使用する。他のNodeバージョンでの検証や導入は不要。レビュアーは未追跡ファイルも含めコードとUTを確認する。仕様追加不要。`;
  await saveDraft(runDir, specification, 1, specPath);
  await approveSpecification(runDir, specPath);
  const testerSettings = config.roles.tester ?? {};
  const roles = { ...config.roles, tester: { ...testerSettings, skills: [...new Set([...(testerSettings.skills ?? []), 'smoke-test'])] } };
  const run = createCodexRunner({ target, runDir, executable, timeoutMs: config.timeoutMs, roles });
  const state = await orchestrate({ taskName, specification, run, runDir, maxRounds: config.maxRounds, stages: config.stages });
  const guidance = state.history.length > 0 && state.history.every(entry => entry.result.summary.includes('SMOKE_GUIDANCE'));
  const testerResults = state.history.filter(entry => entry.role === 'tester');
  const skill = testerResults.length > 0 && testerResults.every(entry => entry.result.summary.includes('SMOKE_SKILL'));
  console.log(JSON.stringify({ status: state.status, round: state.round, repositoryGuidanceObserved: guidance, explicitSkillObserved: skill }, null, 2));
  if (state.status !== 'completed' || !guidance || !skill) process.exitCode = 2;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
