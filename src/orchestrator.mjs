import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateResult } from './contracts.mjs';
import { validateConfig } from './config.mjs';
import { renderReport, statusLabel } from './reporting.mjs';
import { validateSpecification } from './specification.mjs';

export async function orchestrate({ taskName, specification, run, runDir, maxRounds = 3, stages, progress = console.log, onConsult, readSteering }) {
  const configuration = validateConfig({ maxRounds, ...(stages ? { stages } : {}) });
  if (!specification?.trim()) throw new Error('Specification is required');
  specification = validateSpecification(specification);
  let feedback = null, results = {}, index = 0;
  const state = { taskName, status: 'running', round: 1, revision: 0, stage: null, specification, stages: configuration.stages, history: [] };
  const save = async () => {
    await writeFile(join(runDir, 'state.json'), JSON.stringify(state, null, 2));
    await writeFile(join(runDir, 'status.md'), renderReport(state));
  };
  const record = event => appendFile(join(runDir, 'timeline.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...event }) + '\n');
  const finish = async (status, summary) => {
    state.status = status; state.summary = summary;
    await save();
    await writeFile(join(runDir, 'final-report.md'), renderReport(state));
    await record({ type: 'run_finished', status, summary, blockers: state.blockers ?? [] });
    return state;
  };
  const executeRole = async (role, phase = 'execution', extra = {}) => {
    state.stage = role; state.status = 'running'; state.summary = `${role}が${phase === 'consultation' ? '相談内容を整理' : '作業'}しています。`;
    await save();
    progress(`[${state.round}/${maxRounds}] ${role}${phase === 'consultation' ? '（相談）' : ''}`);
    await record({ type: 'stage_started', round: state.round, revision: state.revision, role, phase });
    let result;
    try { result = validateResult(await run(role, { taskName, phase, specification, revision: state.revision, round: state.round, feedback, results, ...extra })); }
    catch (error) {
      result = { status: 'blocked', summary: `${role}の呼び出しに失敗しました。`, artifacts: [], checks: [], issues: [error.message], decision: role === 'leader' ? 'consult' : 'none', specification: '' };
    }
    state.history.push({ round: state.round, revision: state.revision, role, phase, result });
    state.summary = `${role}: ${result.summary}`;
    await save();
    await record({ type: 'stage_finished', round: state.round, revision: state.revision, role, phase, result });
    progress(`${role} → ${statusLabel(result.status)}: ${result.summary}`);
    return result;
  };
  const invalidate = async reason => {
    for (const entry of state.history) if (entry.phase === 'execution' && !entry.stale) {
      entry.stale = true; entry.invalidatedBy = reason;
    }
    await record({ type: 'results_invalidated', revision: state.revision, reason });
    await save();
  };
  const consult = async (blockedRole, reason, initialLeader) => {
    state.blockers = reason.issues.length ? reason.issues : [reason.summary];
    const askLeader = async (extra = {}) => {
      const response = await executeRole('leader', 'consultation', { blockedRole, reason, ...(reason.currentSpecification ? { currentSpecification: reason.currentSpecification } : {}), ...extra });
      state.status = 'waiting'; state.stage = 'leader'; state.summary = response.summary;
      await save();
      return response;
    };
    const leader = initialLeader ?? await askLeader();
    state.status = 'waiting'; state.stage = 'leader'; state.summary = leader.summary;
    await save();
    await record({ type: 'consultation_requested', round: state.round, blockedRole, blockers: state.blockers });
    if (!onConsult) return null;
    const resolution = await onConsult({ state, blockedRole, reason, leader, specification, askLeader });
    if (!resolution || !['retry', 'restart', 'cancel'].includes(resolution.action)) throw new Error('相談への回答が不正です。');
    await record({ type: 'user_resolution', round: state.round, blockedRole, ...resolution });
    return resolution;
  };
  const resume = async (resolution, { restart = false } = {}) => {
    const nextSpecification = resolution.specification ?? specification;
    if (typeof nextSpecification !== 'string' || !nextSpecification.trim()) throw new Error('再開仕様が空です。');
    validateSpecification(nextSpecification);
    feedback = { results, userGuidance: resolution.guidance ?? '', previousFeedback: feedback?.userGuidance ?? null };
    if (restart || resolution.action === 'restart' || nextSpecification !== specification) {
      await invalidate('仕様またはユーザーの判断条件が更新されました。');
      specification = nextSpecification; state.specification = specification; state.revision++;
      results = {}; index = 0;
      progress('leader> 確定した仕様と回答を引き継ぎ、実装から再実行します。');
    } else progress(`leader> 回答を引き継ぎ、${configuration.stages[index]}を再実行します。`);
    state.blockers = []; state.status = 'running';
    await save();
  };
  try {
    while (true) {
      if (index < configuration.stages.length) {
        const role = configuration.stages[index];
        const result = await executeRole(role);
        const steering = await readSteering?.({ state, specification });
        if (steering) {
          await invalidate(steering.guidance || 'ユーザーによる中止');
          const supersededResults = { ...results, [role]: result };
          results = {};
          feedback = { supersededResults, userGuidance: steering.guidance ?? '' };
          if (steering.action === 'cancel') return finish('cancelled', 'ユーザーが実行中に中止を指示しました。');
          const reason = { ...result, status: 'blocked', summary: '途中指示を受けたため、旧条件の結果を無効化しました。', issues: [steering.guidance], userGuidance: steering.guidance, currentSpecification: steering.currentSpecification, requireRestart: true };
          const resolution = await consult('user', reason);
          if (!resolution) return finish('consult', state.summary);
          if (resolution.action === 'cancel') return finish('cancelled', '途中指示の相談でユーザーが終了しました。');
          await resume(resolution, { restart: true });
          continue;
        }
        results[role] = result;
        if (result.status === 'blocked' || (role === 'leader' && result.decision === 'consult')) {
          const resolution = await consult(role, result, role === 'leader' ? result : undefined);
          if (!resolution) return finish('consult', state.summary);
          if (resolution.action === 'cancel') return finish('cancelled', '相談中にユーザーが終了しました。');
          await resume(resolution);
          continue;
        }
        index++;
        continue;
      }
      const decision = results.leader.decision;
      const gatesPass = configuration.stages.every(role => results[role].status === 'completed')
        && results.tester.checks.length > 0 && results.reviewer.issues.length === 0;
      await record({ type: 'leader_decision', round: state.round, decision, gatesPass });
      if (decision === 'complete' && gatesPass) {
        state.manualChecks = [...new Set(Object.values(results).flatMap(result => result.manualChecks ?? []))];
        return finish(state.manualChecks.length ? 'awaiting_manual' : 'completed', results.leader.summary);
      }
      if (!['complete', 'revise'].includes(decision)) throw new Error(`Unexpected execution decision: ${decision}`);
      feedback = { results, gateRejected: decision === 'complete' && !gatesPass };
      if (state.round >= maxRounds) {
        const reason = { ...results.leader, issues: ['自動修正サイクルの上限に到達しました。続行にはユーザーの判断が必要です。'] };
        const resolution = await consult('leader', reason);
        if (!resolution) return finish('consult', state.summary);
        if (resolution.action === 'cancel') return finish('cancelled', 'サイクル上限の相談でユーザーが終了しました。');
        await resume(resolution, { restart: true });
      } else {
        progress('leader> 完了条件を満たしていないため、結果を引き継いで次のサイクルへ進みます。');
        await invalidate('修正サイクルで再検証します。');
        state.round++; index = 0; results = {};
      }
    }
  } catch (error) {
    state.blockers = [error.message];
    await finish('failed', error.message);
    throw error;
  }
}
