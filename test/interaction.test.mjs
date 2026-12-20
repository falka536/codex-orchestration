import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { loadStartup } from '../src/startup.mjs';
import { saveDraft, approveSpecification } from '../src/specification.mjs';
import { renderReport } from '../src/reporting.mjs';
import { main } from '../src/cli.mjs';

async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'codex-interaction-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('root startup defaults and explicit overrides resolve consistently', async t => {
  const root = await temp(t);
  await writeFile(join(root, 'settings.json'), JSON.stringify({ target: '../target', config: 'config.json' }));
  const defaults = await loadStartup([], { root, cwd: root });
  assert.equal(defaults.target, resolve(root, '../target'));
  assert.equal(defaults.configPath, join(root, 'config.json'));
  const override = await loadStartup(['--target', './other', '--config', './other.json'], { root, cwd: root });
  assert.equal(override.target, join(root, 'other'));
  assert.equal(override.configPath, join(root, 'other.json'));
  assert.equal((await loadStartup(['--demo'], { root })).target, null);
  assert.equal((await loadStartup(['--name', '移動機能'], { root })).name, '移動機能');
  assert.equal((await loadStartup(['--spec', './brief with spaces.md'], { root, cwd: root })).initialSpecPath, join(root, 'brief with spaces.md'));
});

test('missing and invalid startup settings fail with a useful message', async t => {
  const root = await temp(t);
  await assert.rejects(loadStartup([], { root }), /target/);
  await assert.rejects(loadStartup(['--settings', 'missing.json'], { root, cwd: root }), /ENOENT/);
  await assert.rejects(loadStartup(['--config'], { root }), /値が必要/);
  await assert.rejects(loadStartup(['--spec'], { root }), /値が必要/);
  await assert.rejects(loadStartup(['--spec', 'a.md', '--spec', 'b.md'], { root }), /引数/);
  await assert.rejects(loadStartup(['--demo', '--spec', 'a.md'], { root }), /同時指定/);
});

test('initial specification starts planning automatically and waits for run approval', async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const sourcePath = join(root, 'brief with spaces.md');
  // A source file is data, even when its first line resembles a terminal command.
  const source = '/quit\n\n# Short brief\nBuild a turn based game.\n';
  await writeFile(sourcePath, source);
  const input = new PassThrough();
  const calls = [];
  const output = new Writable({ write(chunk, encoding, callback) {
    if (chunk.toString().includes('leader> 仕様案を確認し、準備ができたら/runしてください。')) {
      assert.deepEqual(calls, ['leader:planning']);
      input.write('/run\n');
    }
    callback();
  } });
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const state = await main({ root, args: ['--target', target, '--spec', sourcePath], input, output,
    runnerFactory: () => async (role, context) => {
      calls.push(`${role}:${context.phase}`);
      if (context.phase === 'planning') {
        assert.equal(context.currentSpecification, source);
        return { ...good, decision: 'ready', specification: '# Expanded\nTurn based game acceptance criteria.' };
      }
      assert.equal(context.specification, '# Expanded\nTurn based game acceptance criteria.');
      return { ...good, checks: role === 'tester' ? ['test: passed'] : [], decision: role === 'leader' ? 'complete' : 'none' };
    }
  });
  input.end();
  assert.equal(state.status, 'completed');
  assert.deepEqual(calls, ['leader:planning', 'worker:execution', 'tester:execution', 'reviewer:execution', 'leader:execution']);
  assert.equal(await readFile(sourcePath, 'utf8'), source);
  const [name] = await readdir(join(root, 'tasks'));
  const logs = join(root, 'tasks', name, 'logs');
  assert.equal(await readFile(join(logs, 'specifications', '01.md'), 'utf8'), source);
  assert.match(await readFile(join(logs, 'specifications', '02.md'), 'utf8'), /Expanded/);
  assert.match(await readFile(join(logs, 'specification.approved.md'), 'utf8'), /Expanded/);
  assert.equal(JSON.parse(await readFile(join(logs, 'session.json'), 'utf8')).initialSpecPath, sourcePath);
});

test('initial brief requiring clarification cannot start execution with run', async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const sourcePath = join(root, 'brief.md');
  await writeFile(sourcePath, '# Brief\nMake a game.');
  const input = new PassThrough();
  let screen = '';
  const output = new Writable({ write(chunk, encoding, callback) { screen += chunk.toString(); callback(); } });
  const calls = [];
  input.end('/run\n');
  const state = await main({ root, args: ['--target', target, '--spec', sourcePath], input, output,
    runnerFactory: () => async (role, context) => {
      calls.push(`${role}:${context.phase}`);
      return { status: 'completed', summary: 'What are the rules?', artifacts: [], checks: [], issues: [], decision: 'clarify', specification: '# Needs clarification' };
    }
  });
  assert.equal(state.status, 'cancelled');
  assert.deepEqual(calls, ['leader:planning']);
  assert.match(screen, /先に仕様を整理/);
});

test('unreadable or empty initial specifications fail before task creation or AI startup', async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const empty = join(root, 'empty.md');
  await writeFile(empty, '\uFEFF \n');
  let started = false;
  for (const [path, expected] of [[join(root, 'missing.md'), /ENOENT/], [empty, /仕様ファイルが空/], [target, /EISDIR|EPERM/]]) {
    await assert.rejects(main({ root, args: ['--target', target, '--spec', path],
      runnerFactory: () => { started = true; throw new Error('Unexpected AI startup'); }
    }), expected);
  }
  assert.equal(started, false);
  assert.ok(!(await readdir(root)).includes('tasks'));
});

test('run approval uses the edited Markdown and preserves original drafts', async t => {
  const runDir = await temp(t);
  await saveDraft(runDir, '# Original\n\nOriginal criteria', 1);
  await writeFile(join(runDir, 'specification.md'), '# Edited\n\nUser criteria\n');
  assert.equal(await approveSpecification(runDir), '# Edited\n\nUser criteria');
  assert.match(await readFile(join(runDir, 'specification.approved.md'), 'utf8'), /User criteria/);
  assert.match(await readFile(join(runDir, 'specifications', '01.md'), 'utf8'), /Original criteria/);
  await writeFile(join(runDir, 'specification.md'), ' \n');
  await assert.rejects(approveSpecification(runDir), /空/);
});

test('report keeps blocker evidence and identifies unexecuted stages', () => {
  const text = renderReport({ status: 'consult', stage: 'worker', round: 1, summary: 'Stopped', blockers: ['Browser unavailable'], stages: ['worker', 'tester', 'leader'], history: [{ round: 1, role: 'worker', result: { status: 'blocked', summary: 'Implemented', checks: ['typecheck passed'], issues: ['Browser unavailable'], artifacts: ['src/main.ts'] } }] });
  assert.match(text, /Browser unavailable/);
  assert.match(text, /tester \| 未実行/);
  assert.match(text, /typecheck passed/);
  assert.match(text, /src\/main.ts/);
});

test('report shows the active retry instead of its previous result', () => {
  const text = renderReport({ status: 'running', stage: 'worker', round: 1, revision: 0,
    stages: ['worker', 'tester', 'reviewer', 'leader'],
    history: [{ role: 'worker', phase: 'execution', round: 1, revision: 0,
      result: { status: 'blocked', summary: 'Previous attempt', checks: [], issues: ['Tool unavailable'], artifacts: [] } }] });
  assert.match(text, /worker \| 実行中/);
  assert.match(text, /Tool unavailable/);
  assert.match(text, /tester \| 未実行/);
});

test('blocked work returns to leader and waits for the user to quit', async t => {
  const root = await temp(t);
  await mkdir(join(root, 'target'));
  await writeFile(join(root, 'settings.json'), JSON.stringify({ target: './target' }));
  const input = new PassThrough();
  let screen = '';
  const output = new Writable({ write(chunk, encoding, callback) { screen += chunk.toString(); callback(); } });
  const calls = [];
  const result = { status: 'completed', summary: 'Ready', artifacts: [], checks: [], issues: [], decision: 'ready', specification: '# Goal\n\nAcceptance criteria' };
  const running = main({ args: [], root, input, output, runnerFactory: () => async (role, context) => {
    calls.push(role);
    return context.phase === 'planning' ? result : { ...result, status: 'blocked', summary: 'Implemented', issues: ['Browser unavailable'], decision: 'none', specification: '' };
  } });
  input.end('Build a feature\n/run\n/quit\n');
  const state = await running;
  assert.equal(state.status, 'cancelled');
  assert.deepEqual(calls, ['leader', 'worker', 'leader']);
  assert.match(screen, /実装 → テスト → レビューを開始/);
  assert.match(screen, /リーダーへ相談/);
  assert.match(screen, /\/retry/);
  assert.match(screen, /中止/);
  assert.match(screen, /Browser unavailable/);
  assert.match(screen, /依頼は完了していません/);
  const [runId] = await readdir(join(root, 'tasks'));
  assert.match(await readFile(join(root, 'tasks', runId, 'logs', 'specification.approved.md'), 'utf8'), /Acceptance criteria/);
  assert.match(await readFile(join(root, 'tasks', runId, 'specification.md'), 'utf8'), /Acceptance criteria/);
  assert.match(await readFile(join(root, 'tasks', runId, 'logs', 'final-report.md'), 'utf8'), /Browser unavailable/);
  const timeline = (await readFile(join(root, 'tasks', runId, 'logs', 'timeline.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(timeline.some(event => event.type === 'consultation_requested'));
  assert.ok(timeline.some(event => event.type === 'user_resolution' && event.action === 'cancel'));
});

test('user answers the leader and retries blocked work in the same terminal session', async t => {
  const root = await temp(t);
  await mkdir(join(root, 'target'));
  await writeFile(join(root, 'settings.json'), JSON.stringify({ target: './target' }));
  const input = new PassThrough();
  let screen = '', workerAttempts = 0;
  const output = new Writable({ write(chunk, encoding, callback) { screen += chunk.toString(); callback(); } });
  const calls = [];
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const running = main({ args: [], root, input, output, runnerFactory: () => async (role, context) => {
    calls.push(`${role}:${context.phase}`);
    if (context.phase === 'planning') return { ...good, decision: 'ready', specification: '# Goal\n\nAcceptance criteria' };
    if (context.phase === 'consultation') return { ...good, decision: context.conversation ? 'ready' : 'clarify', summary: '環境を修復してから再試行しますか？' };
    if (role === 'worker' && ++workerAttempts === 1) return { ...good, status: 'blocked', issues: ['Tool unavailable'] };
    if (role === 'worker') assert.match(context.feedback.userGuidance, /環境を修復しました/);
    if (role === 'tester') return { ...good, checks: ['npm test: passed'] };
    return { ...good, decision: role === 'leader' ? 'complete' : 'none' };
  } });
  input.end('Build a feature\n/run\n環境を修復しました\n/retry\n');
  const state = await running;
  assert.equal(state.status, 'completed');
  assert.deepEqual(calls, ['leader:planning', 'worker:execution', 'leader:consultation', 'leader:consultation', 'worker:execution', 'tester:execution', 'reviewer:execution', 'leader:execution']);
  assert.match(screen, /リーダーへ相談/);
  assert.match(screen, /workerを再実行/);
  assert.match(screen, /========== 完了/);
});

test('input during execution invalidates the old result and requires approved restart', async t => {
  const root = await temp(t);
  await mkdir(join(root, 'target'));
  await writeFile(join(root, 'settings.json'), JSON.stringify({ target: './target' }));
  const input = new PassThrough();
  let screen = '', attempts = 0;
  const output = new Writable({ write(chunk, encoding, callback) { screen += chunk.toString(); callback(); } });
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const calls = [];
  const running = main({ root, args: [], input, output, runnerFactory: () => async (role, context) => {
    calls.push(`${role}:${context.phase}:${context.revision ?? 'planning'}`);
    if (context.phase === 'planning') {
      input.write('/run\n');
      return { ...good, decision: 'ready', specification: '# Original' };
    }
    if (role === 'worker' && ++attempts === 1) {
      input.write('/status\nChange movement limit to 2\n');
      return good;
    }
    if (context.phase === 'consultation') {
      assert.match(context.reason.userGuidance, /movement limit to 2/);
      assert.deepEqual(context.results, {});
      input.write('/retry\n/run\n');
      return { ...good, decision: 'ready', specificationEdits: [{ before: 'Original', after: 'Updated\n\nMovement limit: 2' }] };
    }
    assert.equal(context.revision, 1);
    assert.match(context.specification, /Movement limit: 2/);
    assert.match(context.feedback.userGuidance, /movement limit to 2/);
    return { ...good, checks: role === 'tester' ? ['npm test: passed'] : [], decision: role === 'leader' ? 'complete' : 'none' };
  } });
  input.write('Build movement\n');
  const state = await running;
  input.end();
  assert.equal(state.status, 'completed');
  assert.equal(state.history[0].stale, true);
  assert.deepEqual(calls, ['leader:planning:planning', 'worker:execution:0', 'leader:consultation:0', 'worker:execution:1', 'tester:execution:1', 'reviewer:execution:1', 'leader:execution:1']);
  assert.match(screen, /途中指示で旧条件の結果は無効/);
  const [name] = await readdir(join(root, 'tasks'));
  const report = await readFile(join(root, 'tasks', name, 'logs', 'final-report.md'), 'utf8');
  assert.match(report, /無効・参考記録/);
});

test('editing the specification during execution returns the edited draft to the leader', async t => {
  const root = await temp(t);
  await mkdir(join(root, 'target'));
  await writeFile(join(root, 'settings.json'), JSON.stringify({ target: './target' }));
  const input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const running = main({ root, args: [], input, output, runnerFactory: () => async (role, context) => {
    if (context.phase === 'planning') {
      input.write('/run\n');
      return { ...good, decision: 'ready', specification: '# Original' };
    }
    if (role === 'worker') {
      const [name] = await readdir(join(root, 'tasks'));
      await writeFile(join(root, 'tasks', name, 'specification.md'), '# Edited by user');
      return good;
    }
    assert.equal(context.phase, 'consultation');
    assert.equal(context.currentSpecification, '# Edited by user');
    input.write('/quit\n');
    return { ...good, decision: 'clarify' };
  } });
  input.write('Build feature\n');
  const state = await running;
  input.end();
  assert.equal(state.status, 'cancelled');
  assert.equal(state.history.filter(entry => entry.phase === 'execution').length, 1);
  assert.equal(state.history[0].stale, true);
});

test('guidance arriving during final status display prevents completion', async t => {
  const root = await temp(t);
  await mkdir(join(root, 'target'));
  await writeFile(join(root, 'settings.json'), JSON.stringify({ target: './target' }));
  const input = new PassThrough();
  let finalStage = false, injected = false;
  const output = new Writable({ write(chunk, encoding, callback) {
    if (finalStage && chunk.toString().startsWith('# ') && !injected) {
      injected = true;
      input.write('Change acceptance criteria before completion\n');
    }
    callback();
  } });
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const running = main({ root, args: [], input, output, runnerFactory: () => async (role, context) => {
    if (context.phase === 'planning') {
      input.write('/run\n');
      return { ...good, decision: 'ready', specification: '# Original' };
    }
    if (context.phase === 'consultation') {
      assert.match(context.reason.userGuidance, /Change acceptance criteria/);
      input.write('/quit\n');
      return { ...good, decision: 'clarify' };
    }
    if (role === 'leader') {
      finalStage = true;
      input.write('/status\n');
    }
    return { ...good, checks: role === 'tester' ? ['test: passed'] : [], decision: role === 'leader' ? 'complete' : 'none' };
  } });
  input.write('Build feature\n');
  const state = await running;
  input.end();
  assert.equal(injected, true);
  assert.equal(state.status, 'cancelled');
  assert.equal(state.history.filter(entry => entry.stale).length, 4);
});

test('consultation memos cannot erase game requirements and manual checks do not cause a restart loop', { timeout: 5000 }, async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const input = new PassThrough();
  let screen = '', workers = 0, testers = 0, consultations = 0;
  const output = new Writable({ write(chunk, encoding, callback) { screen += chunk.toString(); callback(); } });
  const original = '# Battle\n\n## Rules\nTwo teams, two units each.\nMovement: 3 steps.\nHP: 3.\nAttack: 1 damage.\n\n## Acceptance\nReset: tester.\nUser checks the board display.';
  const updated = original.replace('Reset: tester.', 'Reset: user manual.');
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const calls = [];
  const running = main({ root, args: ['--target', target], input, output, runnerFactory: () => async (role, context) => {
    calls.push(`${role}:${context.phase}`);
    if (context.phase === 'planning') {
      input.write('/run\n');
      return { ...good, decision: 'ready', specification: original };
    }
    if (context.phase === 'consultation') {
      consultations++;
      if (consultations === 1) {
        input.write('/run\nMove reset verification to the user\n');
        return { ...good, decision: 'ready', specification: '## Change proposal\nReset is user-owned; other requirements unchanged.' };
      }
      assert.equal(context.currentSpecification.trim(), original);
      input.write('/run\n');
      return { ...good, summary: 'この相談ではテストを実行しない。/runで再開してください。', decision: 'ready',
        specificationEdits: [{ before: 'Reset: tester.', after: 'Reset: user manual.' }] };
    }
    assert.equal(context.specification, context.revision === 0 ? original : updated);
    if (role === 'worker') workers++;
    if (role === 'tester') {
      testers++;
      if (testers === 1) return { ...good, status: 'blocked', issues: ['Need agreement on reset ownership'] };
      return { ...good, checks: ['npm test: 16 passed; exit 0', 'typecheck and build: exit 0'], manualChecks: ['User checks reset in the browser.'] };
    }
    return { ...good, decision: role === 'leader' ? 'complete' : 'none' };
  } });
  input.write('Implement the battle\n');
  const state = await running;
  input.end();
  assert.equal(state.status, 'awaiting_manual');
  assert.equal(workers, 2);
  assert.equal(testers, 2);
  assert.equal(consultations, 2);
  assert.equal(state.revision, 1);
  assert.equal(calls.filter(value => value === 'reviewer:execution').length, 1);
  assert.match(screen, /未適用の仕様変更案/);
  assert.match(screen, /自動工程完了・手動確認待ち/);
  assert.doesNotMatch(screen, /依頼は完了していません/);
  const [name] = await readdir(join(root, 'tasks'));
  const logs = join(root, 'tasks', name, 'logs');
  assert.equal((await readFile(join(logs, 'approved', '01.md'), 'utf8')).trim(), original);
  assert.equal((await readFile(join(logs, 'approved', '02.md'), 'utf8')).trim(), updated);
  assert.equal((await readdir(join(logs, 'specification-proposals'))).length, 2);
  assert.match(await readFile(join(logs, 'final-report.md'), 'utf8'), /\[ \] User checks reset/);
});

test('a consultation restriction in a proposed edit never reaches a restarted worker', { timeout: 5000 }, async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const input = new PassThrough();
  let screen = '', workers = 0;
  const output = new Writable({ write(chunk, encoding, callback) { screen += chunk.toString(); callback(); } });
  const original = '# Game\n\n## Acceptance\nRun automatic tests.\nUser checks the board.';
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const running = main({ root, args: ['--target', target], input, output, runnerFactory: () => async (role, context) => {
    if (context.phase === 'planning') {
      input.write('/run\n');
      return { ...good, decision: 'ready', specification: original };
    }
    if (context.phase === 'consultation') {
      input.write('/run\n/quit\n');
      return { ...good, decision: 'ready', specificationEdits: [{ before: 'Run automatic tests.', after: 'この相談ではテスト実行、実行再開を行わない。' }] };
    }
    if (role === 'worker') { workers++; return good; }
    return { ...good, status: 'blocked', issues: ['Runtime unavailable'] };
  } });
  input.write('Implement game\n');
  const state = await running;
  input.end();
  assert.equal(state.status, 'cancelled');
  assert.equal(workers, 1);
  assert.match(screen, /相談中の実行禁止/);
  assert.match(screen, /未適用の仕様変更案/);
  const [name] = await readdir(join(root, 'tasks'));
  assert.equal((await readFile(join(root, 'tasks', name, 'specification.md'), 'utf8')).trim(), original);
});

test('real review issues are repaired once while user-only checks remain pending', { timeout: 5000 }, async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const calls = [];
  const running = main({ root, args: ['--target', target], input, output, runnerFactory: () => async (role, context) => {
    calls.push(`${role}:${context.phase}:${context.round ?? 0}`);
    if (context.phase === 'planning') {
      input.write('/run\n');
      return { ...good, decision: 'ready', specification: '# Game\nUser checks the board manually.' };
    }
    assert.equal(context.phase, 'execution', 'No repeated manual-check consultation is expected');
    if (role === 'tester') return { ...good, checks: ['npm test: 16 passed; exit 0'], manualChecks: ['User checks reset.'] };
    if (role === 'reviewer' && context.round === 1) return { ...good, status: 'needs_changes', issues: ['Attack display incorrectly says movement is available'] };
    if (role === 'worker' && context.round === 2) assert.match(context.feedback.results.reviewer.issues[0], /Attack display/);
    return { ...good, decision: role === 'leader' ? (context.round === 1 ? 'revise' : 'complete') : 'none' };
  } });
  input.write('Implement game\n');
  const state = await running;
  input.end();
  assert.equal(state.status, 'awaiting_manual');
  assert.equal(state.round, 2);
  assert.equal(calls.length, 9);
  assert.equal(state.history.filter(entry => entry.stale).length, 4);
});

test('follow-up planning edits preserve unrelated requirements and can be approved', { timeout: 5000 }, async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const original = '# Game\nMovement: 3 steps.\nHP: 3.\nTwo units per team.';
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  let planningCalls = 0;
  const running = main({ root, args: ['--target', target], input, output, runnerFactory: () => async (role, context) => {
    if (context.phase === 'planning') {
      planningCalls++;
      if (planningCalls === 1) {
        assert.equal(context.specificationUpdateMode, 'initial_full');
        return { ...good, decision: 'ready', specification: original };
      }
      assert.equal(context.specificationUpdateMode, 'anchored_edits');
      assert.equal(context.currentSpecification.trim(), original);
      return { ...good, decision: 'ready', specificationEdits: [{ before: 'Movement: 3 steps.', after: 'Movement: 2 steps.' }] };
    }
    assert.equal(context.specification, original.replace('Movement: 3 steps.', 'Movement: 2 steps.'));
    return { ...good, checks: role === 'tester' ? ['test: passed'] : [], decision: role === 'leader' ? 'complete' : 'none' };
  } });
  input.end('Make a game\nChange movement\n/run\n');
  assert.equal((await running).status, 'completed');
  assert.equal(planningCalls, 2);
});

test('a short memo in follow-up planning cannot replace the draft or start execution', { timeout: 5000 }, async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const original = '# Game\nMovement: 3 steps.\nHP: 3.';
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'ready', specification: original };
  let calls = 0;
  const running = main({ root, args: ['--target', target], input, output, runnerFactory: () => async (role, context) => {
    calls++;
    assert.equal(context.phase, 'planning');
    return calls === 1 ? good : { ...good, specification: 'Change only movement. All else stays the same.' };
  } });
  input.end('Make a game\nChange movement\n/run\n/quit\n');
  assert.equal((await running).status, 'cancelled');
  assert.equal(calls, 2);
  const [name] = await readdir(join(root, 'tasks'));
  assert.equal((await readFile(join(root, 'tasks', name, 'specification.md'), 'utf8')).trim(), original);
});

test('a user can manually incorporate an unapplied planning proposal before run', { timeout: 5000 }, async t => {
  const root = await temp(t);
  const target = join(root, 'target');
  await mkdir(target);
  const input = new PassThrough();
  const original = '# Game\nMovement: 3 steps.\nHP: 3.';
  const updated = original.replace('Movement: 3 steps.', 'Movement: 2 steps.');
  let edited = false, planningCalls = 0;
  const output = new Writable({ write(chunk, encoding, callback) {
    if (!edited && chunk.toString().includes('変更メモは')) {
      edited = true;
      readdir(join(root, 'tasks')).then(([name]) => writeFile(join(root, 'tasks', name, 'specification.md'), updated))
        .then(() => { input.end('/run\n'); callback(); }, callback);
    } else callback();
  } });
  const good = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
  const running = main({ root, args: ['--target', target], input, output, runnerFactory: () => async (role, context) => {
    if (context.phase === 'planning') {
      planningCalls++;
      return { ...good, decision: 'ready', specification: planningCalls === 1 ? original : 'Only change movement to 2 steps.' };
    }
    assert.equal(context.specification, updated);
    return { ...good, checks: role === 'tester' ? ['test: passed'] : [], decision: role === 'leader' ? 'complete' : 'none' };
  } });
  input.write('Make a game\nChange movement\n');
  assert.equal((await running).status, 'completed');
  assert.equal(edited, true);
});
