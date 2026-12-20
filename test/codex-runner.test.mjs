import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCodexRunner } from '../src/codex-runner.mjs';

test('role-specific models and reasoning reach the CLI without a shell', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-runner-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const calls = [];
  const spawnProcess = (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = () => {
      child.stdout.emit('data', '{"type":"thread.');
      child.stdout.emit('data', 'started","thread_id":"test"}\n');
      child.stderr.emit('data', 'fixture diagnostic\n');
      const result = { status: 'completed', summary: 'fixture response', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };
      writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result))
        .then(() => child.emit('close', 0), error => child.emit('error', error));
    };
    return child;
  };
  const run = createCodexRunner({
    target: runDir, runDir, executable: process.execPath, spawnProcess,
    roles: {
      leader: { model: 'leader-model', reasoningEffort: 'low' },
      tester: { model: 'test-model', reasoningEffort: 'medium', skills: ['project-test'] }
    }
  });
  await run('leader', { phase: 'planning', conversation: [] });
  await run('tester', { phase: 'execution', results: {} });
  await run('leader', { phase: 'execution', round: 1, results: {} });
  const value = (call, flag) => call.args[call.args.indexOf(flag) + 1];
  assert.equal(value(calls[0], '--model'), 'leader-model');
  assert.equal(value(calls[1], '--model'), 'test-model');
  assert.equal(value(calls[0], '-c'), 'model_reasoning_effort="low"');
  assert.equal(value(calls[1], '-c'), 'model_reasoning_effort="medium"');
  assert.equal(value(calls[0], '--sandbox'), 'read-only');
  assert.equal(value(calls[1], '--sandbox'), 'workspace-write');
  assert.ok(calls.every(call => call.options.shell === false));
  assert.match(await readFile(join(runDir, 'tester', '02', 'prompt.txt'), 'utf8'), /\$project-test/);
  assert.deepEqual((await readdir(runDir)).sort(), ['leader', 'tester']);
  assert.deepEqual((await readdir(join(runDir, 'leader'))).sort(), ['01', '03']);
  for (const [role, number] of [['leader', '01'], ['tester', '02'], ['leader', '03']]) {
    const callDir = join(runDir, role, number);
    assert.deepEqual((await readdir(callDir)).sort(), ['activity.json', 'events.jsonl', 'input.json', 'invocation.json', 'prompt.txt', 'report.md', 'result.json', 'schema.json', 'stderr.log']);
    assert.equal(JSON.parse(await readFile(join(callDir, 'result.json'), 'utf8')).status, 'completed');
    assert.equal(JSON.parse(await readFile(join(callDir, 'events.jsonl'), 'utf8')).type, 'thread.started');
    assert.equal(await readFile(join(callDir, 'stderr.log'), 'utf8'), 'fixture diagnostic\n');
  }
  const invocation = JSON.parse(await readFile(join(runDir, 'leader', '03', 'invocation.json'), 'utf8'));
  assert.equal(invocation.requestedModel, 'leader-model');
  assert.equal(invocation.phase, 'execution');
  assert.equal(invocation.round, 1);
  assert.deepEqual(invocation.args, calls[2].args);
});

test('handoffs reference specification and reports, and restore the previous role attempt', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-handoff-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const result = { status: 'completed', summary: 'short summary', artifacts: ['src/example.js'], checks: ['detailed-evidence'], issues: [], decision: 'none', specification: '' };
  const run = createCodexRunner({ target: runDir, runDir, executable: process.execPath,
    spawnProcess: (exe, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
      child.stdin.end = () => { writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result)).then(() => child.emit('close', 0), error => child.emit('error', error)); };
      return child;
    }
  });
  const first = await run('worker', { phase: 'execution', specification: 'Original criteria', revision: 0 });
  await run('tester', { phase: 'execution', specification: 'Original criteria', revision: 0, results: { worker: first } });
  await run('worker', { phase: 'execution', specification: 'New criteria', revision: 1, feedback: { results: { worker: first }, userGuidance: 'Fix boundary' } });
  const testerInput = JSON.parse(await readFile(join(runDir, 'tester', '02', 'input.json'), 'utf8'));
  assert.equal(testerInput.results.worker.checks, undefined);
  assert.deepEqual(JSON.parse(await readFile(testerInput.results.worker.resultPath, 'utf8')), first);
  const repairInput = JSON.parse(await readFile(join(runDir, 'worker', '03', 'input.json'), 'utf8'));
  assert.equal(repairInput.previousAttempt.revision, 0);
  assert.equal(repairInput.previousAttempt.resultPath, join(runDir, 'worker', '01', 'result.json'));
  assert.equal(await readFile(repairInput.specificationPath, 'utf8'), 'New criteria');
  assert.equal(repairInput.feedback.userGuidance, 'Fix boundary');
  assert.match(await readFile(repairInput.previousAttempt.reportPath, 'utf8'), /detailed-evidence/);
  assert.doesNotMatch(await readFile(join(runDir, 'worker', '03', 'prompt.txt'), 'utf8'), /Original criteria|detailed-evidence/);
});
