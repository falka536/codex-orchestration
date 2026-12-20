import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resultSchema, validateResult } from './contracts.mjs';
import { findCodexExecutable } from './executable.mjs';

// CLI transport only. The orchestrator does not depend on Codex event formats.
export function createCodexRunner({ target, runDir, timeoutMs = 600000, executable, roles = {}, spawnProcess = spawn }) {
  let sequence = 0;
  let resolvedExecutable;
  return async function run(role, context) {
    if (!/^[a-z][a-z0-9_-]*$/.test(role)) throw new Error('Invalid role name');
    resolvedExecutable ??= await findCodexExecutable({ explicit: executable });
    const settings = roles[role] ?? {};
    const callDir = join(runDir, role, String(++sequence).padStart(2, '0'));
    await mkdir(callDir, { recursive: true });
    const schemaPath = join(callDir, 'schema.json');
    const resultPath = join(callDir, 'result.json');
    const instruction = await readFile(new URL(`../roles/${role}.md`, import.meta.url), 'utf8');
    const skills = settings.skills ?? [];
    const skillInstruction = skills.length ? `\n使用する既存スキル: ${skills.map(skill => `$${skill}`).join(', ')}。利用可能一覧で名前と場所を確認し、各SKILL.mdを読んで手順に従う。見つからない・実行できない場合はblockedで報告する。スキルによる外部変更や権限拡大も共通制約に従う。` : '';
    const prompt = `${instruction}\n\n共通制約: サブエージェントを起動しない。commit/push、公開、外部サービスへの変更、依存関係のインストール、対象ディレクトリ外の変更は禁止。必要ならblockedで報告する。仕様の変更は提案に留める。テスト結果は実行した事実のみを記載する。適用範囲のAGENTS.mdと、その参照ファイルを確認し従う。${skillInstruction}\n\n入力(JSON):\n${JSON.stringify(context, null, 2)}`;
    await writeFile(schemaPath, JSON.stringify(resultSchema, null, 2));
    await writeFile(join(callDir, 'prompt.txt'), prompt);
    const args = ['exec', '--ephemeral', '--no-subagents', '--cd', target,
      '--sandbox', settings.sandbox ?? (['worker', 'tester'].includes(role) ? 'workspace-write' : 'read-only'),
      '--json', '--output-schema', schemaPath, '--output-last-message', resultPath, '-'];
    if (settings.profile) args.splice(1, 0, '--profile', settings.profile);
    if (settings.model) args.splice(1, 0, '--model', settings.model);
    if (settings.reasoningEffort) args.splice(1, 0, '-c', `model_reasoning_effort="${settings.reasoningEffort}"`);
    await writeFile(join(callDir, 'invocation.json'), JSON.stringify({
      role, sequence, phase: context.phase ?? null, round: context.round ?? null,
      requestedModel: settings.model ?? null,
      requestedReasoningEffort: settings.reasoningEffort ?? null,
      executable: resolvedExecutable, args
    }, null, 2));
    let stdout = '', stderr = '';
    try {
      await new Promise((resolve, reject) => {
        const child = spawnProcess(resolvedExecutable, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill();
        }, timeoutMs);
        child.stdout.on('data', data => { stdout += data; });
        child.stderr.on('data', data => { stderr += data; });
        child.stdin.on('error', () => {});
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('close', code => {
          clearTimeout(timer);
          if (timedOut) reject(new Error(`Codex ${role} timed out; inspect processes before retrying`));
          else if (code !== 0) reject(new Error(`Codex ${role} exited with code ${code}; see stderr log`));
          else resolve();
        });
        child.stdin.end(prompt);
      });
      return validateResult(JSON.parse(await readFile(resultPath, 'utf8')));
    } finally {
      await writeFile(join(callDir, 'events.jsonl'), stdout);
      await writeFile(join(callDir, 'stderr.log'), stderr);
    }
  };
}
