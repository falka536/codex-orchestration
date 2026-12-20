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
});

test('missing and invalid startup settings fail with a useful message', async t => {
  const root = await temp(t);
  await assert.rejects(loadStartup([], { root }), /target/);
  await assert.rejects(loadStartup(['--settings', 'missing.json'], { root, cwd: root }), /ENOENT/);
  await assert.rejects(loadStartup(['--config'], { root }), /値が必要/);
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
      return { ...good, decision: 'ready', specification: '# Updated\n\nMovement limit: 2' };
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
