import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateResult } from './contracts.mjs';
import { validateConfig } from './config.mjs';

export async function orchestrate({ specification, run, runDir, maxRounds = 3, stages, progress = console.log }) {
  const configuration = validateConfig({ maxRounds, ...(stages ? { stages } : {}) });
  if (!specification?.trim()) throw new Error('Specification is required');
  if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new Error('Invalid maxRounds');
  let feedback = null;
  const state = { status: 'running', round: 0, stage: null, specification, stages: configuration.stages, history: [] };
  const save = () => writeFile(join(runDir, 'state.json'), JSON.stringify(state, null, 2));
  const finish = async (status, summary) => {
    state.status = status;
    state.summary = summary;
    await save();
    await writeFile(join(runDir, 'final-report.md'), `# ${status}\n\n${summary}\n\nRounds: ${state.round}\n\nDetails: state.json and per-role logs.\n`);
    return state;
  };
  try {
    for (let round = 1; round <= maxRounds; round++) {
      state.round = round;
      const results = {};
      for (const role of configuration.stages) {
        state.stage = role;
        await save();
        progress(`[${round}/${maxRounds}] ${role}`);
        const result = validateResult(await run(role, { phase: 'execution', specification, round, feedback, results }));
        results[role] = result;
        state.history.push({ round, role, result });
        await save();
        if (result.status === 'blocked') return finish('consult', `${role}: ${result.summary}`);
      }
      const decision = results.leader.decision;
      const gatesPass = configuration.stages.every(role => results[role].status === 'completed')
        && results.tester.checks.length > 0 && results.reviewer.issues.length === 0;
      if (decision === 'complete' && gatesPass && results.leader.status === 'completed') {
        return finish('completed', results.leader.summary);
      }
      if (decision === 'consult') return finish('consult', results.leader.summary);
      if (!['complete', 'revise'].includes(decision)) throw new Error(`Unexpected execution decision: ${decision}`);
      feedback = { results, gateRejected: decision === 'complete' && !gatesPass };
    }
    return finish('consult', '修正サイクルの上限に到達しました。履歴を確認して判断してください。');
  } catch (error) {
    await finish('failed', error.message);
    throw error;
  }
}
