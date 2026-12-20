import { spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resultSchema, validateResult } from './contracts.mjs';
import { findCodexExecutable } from './executable.mjs';

// CLI transport only. The orchestrator does not depend on Codex event formats.
export function createCodexRunner({ target, runDir, timeoutMs = 600000, executable, roles = {}, spawnProcess = spawn, onActivity = () => {} }) {
  let sequence = 0;
  let resolvedExecutable;
  const previousAttempts = new Map();
  const resultReferences = new WeakMap();
  let leaderSessionId = null, leaderStarted = false, leaderSessionInvalid = false;
  return async function run(role, context) {
    if (!/^[a-z][a-z0-9_-]*$/.test(role)) throw new Error('Invalid role name');
    const isLeader = role === 'leader';
    if (isLeader && (leaderSessionInvalid || (leaderStarted && !leaderSessionId))) throw new Error('leaderの会話IDを確認できないため続行できません。新しい会話には自動で切り替えません。');
    const resumedSessionId = isLeader ? leaderSessionId : null;
    resolvedExecutable ??= await findCodexExecutable({ explicit: executable });
    const settings = roles[role] ?? {};
    const callDir = join(runDir, role, String(++sequence).padStart(2, '0'));
    await mkdir(callDir, { recursive: true });
    const schemaPath = join(callDir, 'schema.json');
    const resultPath = join(callDir, 'result.json');
    const instruction = await readFile(new URL(`../roles/${role}.md`, import.meta.url), 'utf8');
    const skills = settings.skills ?? [];
    const skillInstruction = skills.length ? `\n使用する既存スキル: ${skills.map(skill => `$${skill}`).join(', ')}。利用可能一覧で名前と場所を確認し、各SKILL.mdを読んで手順に従う。見つからない・実行できない場合はblockedで報告する。スキルによる外部変更や権限拡大も共通制約に従う。` : '';
    const inputPath = join(callDir, 'input.json');
    const previousAttempt = previousAttempts.get(`${role}:${context.phase ?? 'execution'}`) ?? null;
    const phase = context.phase ?? 'execution';
    const fileInput = { ...context, previousAttempt, executionControl: {
      phase, workAuthorized: phase === 'execution', revision: context.revision ?? null,
      instruction: phase === 'execution' ? '確定仕様に基づく、この担当の工程は実行許可済みです。過去の相談中の待機指示は適用しません。' : '仕様相談のみです。実装・テストの実行は許可していません。'
    } };
    if (context.specification) {
      fileInput.specificationPath = join(callDir, 'specification.md');
      await writeFile(fileInput.specificationPath, context.specification);
      delete fileInput.specification;
    }
    await writeFile(inputPath, JSON.stringify(fileInput, (key, value) => value && typeof value === 'object' && resultReferences.has(value) ? resultReferences.get(value) : value, 2));
    const continuity = isLeader ? '同じ作業中のleaderの会話を継続する。過去の会話より今回の入力ファイル・確定仕様の版・executionControlを優先する。' : '別プロセスであり会話の継続は保証されない。';
    const prompt = `${instruction}\n\n共通制約: サブエージェントを起動しない。commit/push、公開、外部サービスへの変更、依存関係のインストール、対象ディレクトリ外の変更は禁止。必要ならblockedで報告する。仕様の変更は提案に留める。テスト結果は実行した事実のみを記載する。適用範囲のAGENTS.mdと、その参照ファイルを確認し従う。${skillInstruction}\n\n入力ファイル: ${inputPath}\n最初に入力ファイルを読む。参照先の報告も必要に応じて読む。previousAttemptがあれば、同じ役割の前回報告を読み、今回の指摘に対応する。${continuity}\n実行許可と工程はexecutionControlで管理する。相談中の待機・再開手順はsummaryに書き、製品仕様に混ぜない。ユーザー担当と合意済みの未実施の手動確認はmanualChecksへ分離し、自動確認が成功した場合はそれだけを理由にblockedやneeds_changesにしない。自動テストの不足・失敗や実行環境障害をmanualChecksに移して成功扱いしない。旧版・無効の結果は修正の参考資料に限り、現行仕様の完了証拠として使わない。最終応答は指定JSON形式で返す。`;
    await writeFile(schemaPath, JSON.stringify(resultSchema, null, 2));
    await writeFile(join(callDir, 'prompt.txt'), prompt);
    const args = ['exec', '--cd', target,
      '--sandbox', settings.sandbox ?? (['worker', 'tester'].includes(role) ? 'workspace-write' : 'read-only')];
    // Resume inherits this choice; the CLI rejects the flag on an existing session.
    if (!resumedSessionId) args.splice(1, 0, '--no-subagents');
    if (!isLeader) args.splice(1, 0, '--ephemeral');
    if (settings.profile) args.splice(1, 0, '--profile', settings.profile);
    if (settings.model) args.splice(1, 0, '--model', settings.model);
    if (settings.reasoningEffort) args.splice(1, 0, '-c', `model_reasoning_effort="${settings.reasoningEffort}"`);
    if (resumedSessionId) args.push('resume', resumedSessionId);
    args.push('--json', '--output-schema', schemaPath, '--output-last-message', resultPath, '-');
    await writeFile(join(callDir, 'invocation.json'), JSON.stringify({
      role, sequence, phase: context.phase ?? null, round: context.round ?? null,
      requestedModel: settings.model ?? null,
      requestedReasoningEffort: settings.reasoningEffort ?? null,
      mode: resumedSessionId ? 'resume' : 'new', sessionId: resumedSessionId,
      executable: resolvedExecutable, args
    }, null, 2));
    const eventPath = join(callDir, 'events.jsonl');
    const stderrPath = join(callDir, 'stderr.log');
    await writeFile(eventPath, '');
    await writeFile(stderrPath, '');
    let writes = Promise.resolve(), logError, buffer = '', sessionError;
    const queue = task => { writes = writes.then(task).catch(error => { logError ??= error; }); };
    const activity = (type, message) => {
      const value = { role, sequence, type, message, receivedAt: new Date().toISOString() };
      queue(() => writeFile(join(callDir, 'activity.json'), JSON.stringify(value, null, 2)));
      onActivity(value);
    };
    const receive = data => {
      queue(() => appendFile(eventPath, data));
      buffer += data.toString();
      let boundary;
      while ((boundary = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 1);
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (isLeader && event.type === 'thread.started' && typeof event.thread_id === 'string' && event.thread_id.trim()) {
          if (leaderSessionId && event.thread_id !== leaderSessionId) {
            leaderSessionInvalid = true;
            sessionError = new Error('leaderの再開で別の会話IDが返されました。自動で会話を切り替えず停止します。');
          } else {
            leaderSessionId = event.thread_id;
            queue(() => writeFile(join(runDir, 'leader-session.json'), JSON.stringify({ threadId: leaderSessionId, target, lastCallDir: callDir }, null, 2)));
          }
        }
        let message = ({ 'thread.started': '接続済み', 'turn.started': '応答処理中', 'turn.completed': '応答完了', 'turn.failed': 'エラー応答' })[event.type];
        if (event.item?.type === 'command_execution') message = `${event.type === 'item.started' ? 'コマンド実行中' : 'コマンド終了'}: ${(event.item.command ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 90)}`;
        else if (event.item?.type === 'mcp_tool_call') message = `ツール: ${event.item.server}.${event.item.tool}`;
        else if (event.item?.type === 'agent_message') message = '担当からのメッセージを受信';
        activity(event.type, message ?? 'CLIイベントを受信');
      }
    };
    activity('starting', 'CLIの応答待ち');
    try {
      await new Promise((resolve, reject) => {
        if (isLeader) leaderStarted = true;
        const child = spawnProcess(resolvedExecutable, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill();
        }, timeoutMs);
        child.stdout.on('data', receive);
        child.stderr.on('data', data => { queue(() => appendFile(stderrPath, data)); activity('stderr', 'CLI診断出力を受信'); });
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
      if (sessionError) throw sessionError;
      if (isLeader && !leaderSessionId) throw new Error('leaderの会話IDを受信できませんでした。新しい会話には自動で切り替えません。');
      const result = validateResult(JSON.parse(await readFile(resultPath, 'utf8')), { allowLegacy: false });
      const reportPath = join(callDir, 'report.md');
      await writeFile(reportPath, [`# ${role}: ${result.status}`, '', result.summary, '', ...[['成果物', result.artifacts], ['確認結果', result.checks], ['指摘', result.issues], ['ユーザー担当の手動確認', result.manualChecks ?? []]].flatMap(([title, values]) => [`## ${title}`, '', ...values.map(value => `- ${value}`), ''])].join('\n'));
      const reference = { resultPath, reportPath, revision: context.revision ?? null, status: result.status, summary: result.summary };
      previousAttempts.set(`${role}:${context.phase ?? 'execution'}`, reference);
      resultReferences.set(result, reference);
      activity('finished', `応答取得: ${result.status}`);
      return result;
    } catch (error) {
      activity('failed', error.message);
      queue(() => appendFile(stderrPath, '\n' + error.message + '\n'));
      throw error;
    } finally {
      await writes;
      if (logError) throw logError;
    }
  };
}
