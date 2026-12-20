import { readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { createCodexRunner } from './codex-runner.mjs';
import { createDemoRunner } from './demo-runner.mjs';
import { orchestrate } from './orchestrator.mjs';
import { loadConfig } from './config.mjs';
import { loadStartup } from './startup.mjs';
import { saveDraft, approveSpecification, saveConsultationProposal, validateSpecification } from './specification.mjs';
import { createTerminalUI } from './terminal-ui.mjs';
import { renderReport } from './reporting.mjs';
import { createTask } from './task.mjs';
import { createInputQueue } from './input-queue.mjs';

export async function main({ args = process.argv.slice(2), root = fileURLToPath(new URL('../', import.meta.url)), input = stdin, output = stdout, runnerFactory = createCodexRunner } = {}) {
  const ui = createTerminalUI(output);
  const options = await loadStartup(args, { root });
  if (options.help) {
    ui.log('npm start [--name <作業名>] [--target <repo>] [--spec <md>] [--config <json>] [--settings <json>]\nnpm run demo\n--spec: 簡易仕様書を読み込み、リーダーとの仕様整理から開始\n既定設定: settings.json / config.json\n/spec: 仕様案表示 /run: 保存済み仕様で開始 /retry: 相談中の担当を再試行 /quit: 中止');
    return;
  }
  const { demo, target } = options;
  const config = await loadConfig(options.configPath);
  if (target && !(await stat(target)).isDirectory()) throw new Error('対象repoはディレクトリである必要があります。');
  const initialSpecification = options.initialSpecPath ? (await readFile(options.initialSpecPath, 'utf8')).trim() : null;
  if (initialSpecification === '') throw new Error('読み込む仕様ファイルが空です。内容を記入してから--specで指定してください。');
  const { taskName, runDir, specPath } = await createTask(root, { name: options.name, demo });
  await writeFile(join(runDir, 'config.json'), JSON.stringify(config, null, 2));
  await writeFile(join(runDir, 'session.json'), JSON.stringify({ taskName, specPath, target, configPath: options.configPath ?? null, initialSpecPath: options.initialSpecPath, demo }, null, 2));
  ui.log(`\n=== Codex Orchestration: ${taskName} ===\n対象: ${target ?? '固定応答デモ'}\n仕様案: ${specPath}\nログ: ${runDir}\n最大サイクル: ${config.maxRounds}`);
  const planningState = { taskName, status: 'waiting', stage: 'leader', round: 0, stages: config.stages, history: [], summary: 'リーダーへの依頼を待っています。' };
  const savePlanning = async () => {
    await writeFile(join(runDir, 'state.json'), JSON.stringify(planningState, null, 2));
    await writeFile(join(runDir, 'status.md'), renderReport(planningState));
  };
  const stopPlanning = async (status, summary, blockers = []) => {
    Object.assign(planningState, { status, summary, blockers });
    await savePlanning();
    await writeFile(join(runDir, 'final-report.md'), renderReport(planningState));
    ui.finish(planningState, runDir);
    return planningState;
  };
  let terminal;
  try {
    let specification, run, onConsult, readSteering, lines;
    if (demo) {
      ui.log('DEMO: AI・実装・実テストは呼び出しません。');
      specification = 'DEMO fixture: implement → test → review → revise → complete';
      await saveDraft(runDir, specification, 1, specPath);
      await approveSpecification(runDir, specPath);
      run = createDemoRunner();
    } else {
      const actualRun = runnerFactory({ target, runDir, timeoutMs: config.timeoutMs, roles: config.roles, onActivity: ui.activity });
      run = async (role, context) => {
        lines?.setExecuting(context.phase === 'execution');
        ui.start(role, config.roles[role]?.model);
        try { return await actualRun(role, context); }
        finally { ui.stop(); }
      };
      terminal = createInterface({ input, output, terminal: Boolean(output.isTTY) });
      lines = createInputQueue(terminal);
      readSteering = async ({ specification: accepted }) => {
        const messages = [];
        let cancel = false;
        const edited = (await readFile(specPath, 'utf8')).trim();
        let pending;
        while ((pending = lines.takeSteering()).length) {
          for (const line of pending) {
            const message = line.trim();
            if (!message) continue;
            if (message === '/quit') { cancel = true; continue; }
            if (message === '/spec') { ui.log(await readFile(specPath, 'utf8')); continue; }
            if (message === '/status') { ui.log(await readFile(join(runDir, 'status.md'), 'utf8')); continue; }
            if (message.startsWith('/')) { ui.log('leader> 実行中は追加指示、/spec、/status、/quitを受け付けます。再開は相談後に/runしてください。'); continue; }
            messages.push(message);
            conversation.push({ role: 'user', phase: 'steering', content: message });
          }
        }
        if (edited !== accepted) messages.push('仕様MDが編集されました。保存済みの仕様案を確認してください。');
        if (!messages.length && !cancel) return null;
        await writeFile(join(runDir, 'conversation.json'), JSON.stringify(conversation, null, 2));
        return { action: cancel ? 'cancel' : 'consult', guidance: messages.join('\n'), currentSpecification: edited };
      };
      const conversation = [];
      let ready = false, leaderReady = false, revision = 0, planningCalls = 0, pendingPlanningProposalBase = null;
      let initialRequest = null;
      if (initialSpecification !== null) {
        await saveDraft(runDir, initialSpecification, ++revision, specPath);
        initialRequest = '起動時に読み込んだ簡易仕様書（currentSpecification）をもとに、仕様案を整理してください。記載された要件を尊重し、不足があれば相談してください。';
        ui.log(`\nleader> 簡易仕様書を読み込みました: ${options.initialSpecPath}\n元ファイルは変更せず、作業用の仕様案をリーダーが整理します。`);
      }
      await savePlanning();
      ui.log(initialRequest ? '\n/spec: 仕様案表示 /run: 編集・保存した仕様で開始 /quit: 中止' : '\nleader> 作りたいものを教えてください。仕様案はMDに保存します。\n/spec: 仕様案表示 /run: 編集・保存した仕様で開始 /quit: 中止');
      while (true) {
          let next;
          if (initialRequest !== null) {
            next = { value: initialRequest, done: false };
            initialRequest = null;
          } else {
            terminal.setPrompt('you> '); terminal.prompt();
            next = await lines.next();
          }
          if (next.done) return await stopPlanning('cancelled', '入力が終了したため中止しました。');
          const message = next.value.trim();
          if (message === '/quit') return await stopPlanning('cancelled', 'ユーザーが中止しました。');
          if (message === '/spec') {
            try { ui.log(await readFile(specPath, 'utf8')); }
            catch (error) { if (error.code !== 'ENOENT') throw error; ui.log('仕様案はまだありません。'); }
            continue;
          }
          if (message === '/run') {
            if (!ready && leaderReady && pendingPlanningProposalBase !== null
              && (await readFile(specPath, 'utf8')).trim() !== pendingPlanningProposalBase) {
              pendingPlanningProposalBase = null;
              ready = true;
            }
            if (!ready) { ui.log('leader> 先に仕様を整理してください。'); continue; }
            try { specification = await approveSpecification(runDir, specPath); }
            catch (error) { ui.log(`leader> ${error.message}`); continue; }
            ui.log('\nleader> 保存済みの仕様を確定しました。実装 → テスト → レビューを開始します。\n実行中の追加指示や/quitは、現在の工程終了後に反映します。');
            break;
          }
          if (!message) continue;
          if (message.startsWith('/')) { ui.log('使用可能なコマンド: /spec /run /quit'); continue; }
          ready = false; leaderReady = false;
          conversation.push({ role: 'user', content: message });
          await writeFile(join(runDir, 'conversation.json'), JSON.stringify(conversation, null, 2));
          let currentSpecification = '';
          try { currentSpecification = await readFile(specPath, 'utf8'); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          if (pendingPlanningProposalBase !== null && currentSpecification.trim() !== pendingPlanningProposalBase) pendingPlanningProposalBase = null;
          planningState.status = 'running'; planningState.summary = 'リーダーが依頼と仕様案を整理しています。';
          await savePlanning();
          const allowInitialSpecification = ++planningCalls === 1 || !currentSpecification.trim();
          const response = await run('leader', { phase: 'planning', conversation, currentSpecification,
            specificationUpdateMode: allowInitialSpecification ? 'initial_full' : 'anchored_edits' });
          conversation.push({ role: 'leader', content: response });
          await writeFile(join(runDir, 'conversation.json'), JSON.stringify(conversation, null, 2));
          ui.log(`\nleader> ${response.summary}`);
          if (response.specification.trim() || response.specificationEdits?.length) {
            try {
              if (allowInitialSpecification && response.specification.trim() && !response.specificationEdits?.length) {
                await saveDraft(runDir, validateSpecification(response.specification), ++revision, specPath);
              } else {
                const proposal = await saveConsultationProposal(runDir, response, ++revision, specPath);
                if (!proposal.applied) throw new Error(`変更メモは${proposal.proposalPath}に保存しました。元の仕様案は保持しています。変更箇所の差分を相談するか、仕様案を編集してください。`);
              }
              pendingPlanningProposalBase = null;
              currentSpecification = await readFile(specPath, 'utf8');
              ui.log(`仕様案: ${specPath}\nエディタで編集して保存できます。/specで全文を表示します。`);
            } catch (error) {
              pendingPlanningProposalBase = currentSpecification.trim();
              ui.log(`leader> 仕様案の更新を適用しませんでした: ${error.message}`);
            }
          }
          if (response.status === 'blocked' || response.decision === 'consult') return await stopPlanning('consult', response.summary, response.issues);
          if (!['ready', 'clarify'].includes(response.decision)) throw new Error('仕様整理の応答が不正です。');
          leaderReady = response.status === 'completed' && response.decision === 'ready';
          ready = leaderReady && pendingPlanningProposalBase === null && Boolean(currentSpecification.trim());
          planningState.status = 'waiting'; planningState.summary = ready ? '仕様案の確認・編集と/runを待っています。' : response.summary;
          await savePlanning();
          if (ready) ui.log('leader> 仕様案を確認し、準備ができたら/runしてください。');
      }
      onConsult = async ({ blockedRole, reason, leader, specification: accepted, askLeader }) => {
        lines.setExecuting(false);
        const answers = reason.userGuidance ? [reason.userGuidance] : [], consultationConversation = [];
        let unappliedProposalBase = null;
        const show = async response => {
          ui.log(`\nleader> ${response.summary}`);
          if (response.issues.length) ui.log(response.issues.map(issue => `- ${issue}`).join('\n'));
          consultationConversation.push({ role: 'leader', content: response });
          conversation.push({ role: 'leader', phase: 'consultation', content: response });
          if (response.specification.trim() || response.specificationEdits?.length) {
            unappliedProposalBase = (await readFile(specPath, 'utf8')).trim();
            try {
              const proposal = await saveConsultationProposal(runDir, response, ++revision, specPath);
              if (proposal.applied) {
                unappliedProposalBase = null;
                ui.log(`仕様の更新案: ${specPath}\n元の本文に変更箇所だけを適用しました。確認・編集し、/runで確定できます。`);
              } else ui.log(`leader> 提案は${proposal.proposalPath}に保存しました。変更メモで仕様全文を置き換えません。採用する場合は仕様案を編集して/run、現行仕様のまま同じ担当を再試行する場合は/retryを使ってください。`);
            } catch (error) { ui.log(`leader> 提案を適用しませんでした: ${error.message}`); }
          }
          await writeFile(join(runDir, 'conversation.json'), JSON.stringify(conversation, null, 2));
        };
        ui.log(`\n=== ${blockedRole}からリーダーへ相談 ===\n${reason.issues.map(issue => `- ${issue}`).join('\n')}`);
        await show(leader);
        ui.log('leader> 対応方針を教えてください。/retry: 同じ担当を再試行 /run: 保存済み仕様で実装から再実行 /spec: 仕様表示 /quit: 終了');
        while (true) {
          terminal.setPrompt('you> '); terminal.prompt();
          const next = await lines.next();
          if (next.done || next.value.trim() === '/quit') return { action: 'cancel' };
          const message = next.value.trim();
          if (!message) continue;
          if (message === '/spec') { ui.log(await readFile(specPath, 'utf8')); continue; }
          if (message === '/retry') {
            if (reason.requireRestart) { ui.log('leader> 途中指示で旧条件の結果は無効です。/runで仕様を確定して実装から再実行してください。'); continue; }
            const edited = (await readFile(specPath, 'utf8')).trim();
            if (edited !== accepted) { ui.log('leader> 仕様案に変更があります。/runで確定して実装から再実行してください。'); continue; }
            return { action: 'retry', guidance: answers.join('\n'), specification: accepted };
          }
          if (message === '/run') {
            if (unappliedProposalBase !== null && (await readFile(specPath, 'utf8')).trim() === unappliedProposalBase) {
              ui.log('leader> 未適用の仕様変更案があります。仕様案へ反映してから/runしてください。現行仕様のまま再試行する場合は/retryを使ってください。');
              continue;
            }
            try { return { action: 'restart', guidance: answers.join('\n'), specification: await approveSpecification(runDir, specPath) }; }
            catch (error) { ui.log(`leader> ${error.message}`); continue; }
          }
          if (message.startsWith('/')) { ui.log('使用可能なコマンド: /retry /run /spec /quit'); continue; }
          answers.push(message);
          consultationConversation.push({ role: 'user', content: message });
          conversation.push({ role: 'user', phase: 'consultation', content: message });
          await writeFile(join(runDir, 'conversation.json'), JSON.stringify(conversation, null, 2));
          const response = await askLeader({ conversation: consultationConversation, currentSpecification: await readFile(specPath, 'utf8') });
          await show(response);
          ui.log('leader> 続行は/retry、仕様を確定して実装からやり直す場合は/runを入力してください。');
        }
      };
    }
    const state = await orchestrate({ taskName, specification, run, runDir, maxRounds: config.maxRounds, stages: config.stages, progress: ui.log, onConsult, readSteering });
    ui.finish(state, runDir);
    return state;
  } catch (error) {
    ui.stop();
    let failed = planningState;
    try { failed = JSON.parse(await readFile(join(runDir, 'state.json'), 'utf8')); } catch { /* Use planning state if no saved state exists. */ }
    Object.assign(failed, { status: 'failed', summary: error.message, blockers: [error.message] });
    await writeFile(join(runDir, 'state.json'), JSON.stringify(failed, null, 2));
    await writeFile(join(runDir, 'status.md'), renderReport(failed));
    await writeFile(join(runDir, 'final-report.md'), renderReport(failed));
    ui.finish(failed, runDir);
    return failed;
  } finally { terminal?.close(); ui.stop(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then(state => {
    if (state?.status === 'failed') process.exitCode = 1;
    else if (['consult', 'awaiting_manual'].includes(state?.status)) process.exitCode = 2;
  }).catch(error => { console.error(`起動できませんでした: ${error.message}`); process.exitCode = 1; });
}
