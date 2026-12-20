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
      const result = { status: 'completed', summary: 'fixture response', artifacts: [], checks: [], issues: [], decision: 'none', specification: '', specificationEdits: [], manualChecks: [] };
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
  assert.deepEqual((await readdir(runDir)).sort(), ['leader', 'leader-session.json', 'tester']);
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
  assert.equal(calls[0].args.includes('--ephemeral'), false);
  assert.equal(calls[1].args.includes('--ephemeral'), true);
  assert.equal(calls[2].args[calls[2].args.indexOf('resume') + 1], 'test');
  assert.equal(invocation.mode, 'resume');
  assert.equal(invocation.sessionId, 'test');
});

test('leader resumes the same conversation across planning, consultation and execution', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-leader-session-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const calls = [];
  const result = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'ready', specification: '', specificationEdits: [], manualChecks: [] };
  const run = createCodexRunner({ target: runDir, runDir, executable: process.execPath,
    roles: { leader: { model: 'leader-model', reasoningEffort: 'low' } },
    spawnProcess: (exe, args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
      child.stdin.end = () => {
        child.stdout.emit('data', '{"type":"thread.started","thread_id":"leader-conversation"}\n');
        writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result)).then(() => child.emit('close', 0));
      };
      return child;
    }
  });
  for (const phase of ['planning', 'consultation', 'execution']) await run('leader', { phase, specification: '# Current requirements', revision: 2 });
  assert.equal(calls[0].includes('resume'), false);
  for (const args of calls.slice(1)) assert.equal(args[args.indexOf('resume') + 1], 'leader-conversation');
  for (const [index, args] of calls.entries()) {
    assert.equal(args.includes('--ephemeral'), false);
    assert.equal(args.includes('--last'), false);
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
    assert.equal(args[args.indexOf('--model') + 1], 'leader-model');
    assert.equal(args.includes('--no-subagents'), index === 0);
    assert.ok(args.includes('--output-schema'));
  }
  const session = JSON.parse(await readFile(join(runDir, 'leader-session.json'), 'utf8'));
  assert.equal(session.threadId, 'leader-conversation');
  const planning = JSON.parse(await readFile(join(runDir, 'leader', '01', 'input.json'), 'utf8'));
  const execution = JSON.parse(await readFile(join(runDir, 'leader', '03', 'input.json'), 'utf8'));
  assert.equal(planning.executionControl.workAuthorized, false);
  assert.equal(execution.executionControl.workAuthorized, true);
  assert.equal(execution.executionControl.revision, 2);
  assert.equal(await readFile(execution.specificationPath, 'utf8'), '# Current requirements');
});

test('leader resume failure never falls back to a new conversation', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-leader-failure-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const calls = [];
  const result = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'ready', specification: '', specificationEdits: [], manualChecks: [] };
  const run = createCodexRunner({ target: runDir, runDir, executable: process.execPath, spawnProcess: (exe, args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.stdin.end = () => {
      if (calls.length > 1) { child.emit('close', 1); return; }
      child.stdout.emit('data', '{"type":"thread.started","thread_id":"original-leader"}\n');
      writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result)).then(() => child.emit('close', 0));
    };
    return child;
  } });
  await run('leader', { phase: 'planning' });
  await assert.rejects(run('leader', { phase: 'consultation' }), /exited with code 1/);
  await assert.rejects(run('leader', { phase: 'consultation' }), /exited with code 1/);
  assert.equal(calls.length, 3);
  for (const args of calls.slice(1)) assert.equal(args[args.indexOf('resume') + 1], 'original-leader');
});

test('leader resume excludes fresh-exec-only subagent flags rejected by the CLI', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-resume-arguments-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const calls = [];
  const result = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'complete', specification: '', specificationEdits: [], manualChecks: [] };
  const run = createCodexRunner({ target: runDir, runDir, executable: process.execPath, spawnProcess: (exe, args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.stdin.end = () => {
      // Reproduce the installed CLI's validation before it contacts the model.
      if (args.includes('resume') && (args.includes('--subagents') || args.includes('--no-subagents'))) {
        child.stderr.emit('data', 'Error: --subagents and --no-subagents require a fresh local exec prompt\n');
        child.emit('close', 1);
        return;
      }
      child.stdout.emit('data', '{"type":"thread.started","thread_id":"continued-leader"}\n');
      writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result)).then(() => child.emit('close', 0));
    };
    return child;
  } });
  await run('leader', { phase: 'planning' });
  await run('leader', { phase: 'execution' });
  await run('leader', { phase: 'consultation' });
  assert.equal(calls.length, 3);
  assert.ok(calls[0].includes('--no-subagents'));
  for (const args of calls.slice(1)) {
    assert.equal(args[args.indexOf('resume') + 1], 'continued-leader');
    assert.equal(args.includes('--subagents'), false);
    assert.equal(args.includes('--no-subagents'), false);
    assert.equal(args.includes('--ephemeral'), false);
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
    assert.ok(args.includes('--output-schema'));
  }
});

test('missing or changed leader conversation ids stop without creating another session', async t => {
  for (const scenario of ['missing', 'changed']) {
    const runDir = await mkdtemp(join(tmpdir(), 'codex-leader-identity-'));
    t.after(() => rm(runDir, { recursive: true, force: true }));
    let count = 0;
    const result = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'ready', specification: '', specificationEdits: [], manualChecks: [] };
    const run = createCodexRunner({ target: runDir, runDir, executable: process.execPath, spawnProcess: (exe, args) => {
      count++;
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
      child.stdin.end = () => {
        if (scenario !== 'missing') child.stdout.emit('data', JSON.stringify({ type: 'thread.started', thread_id: count === 1 ? 'original' : 'unexpected' }) + '\n');
        writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result)).then(() => child.emit('close', 0));
      };
      return child;
    } });
    if (scenario === 'changed') await run('leader', { phase: 'planning' });
    await assert.rejects(run('leader', { phase: 'consultation' }), /会話ID/);
    const previousCount = count;
    await assert.rejects(run('leader', { phase: 'consultation' }), /会話ID/);
    assert.equal(count, previousCount);
  }
});

test('a separate task creates its own leader conversation instead of resuming another task', async t => {
  const root = await mkdtemp(join(tmpdir(), 'codex-separate-leaders-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const result = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'ready', specification: '', specificationEdits: [], manualChecks: [] };
  for (const name of ['first-task', 'second-task']) {
    const runDir = join(root, name);
    const run = createCodexRunner({ target: root, runDir, executable: process.execPath, spawnProcess: (exe, args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
      child.stdin.end = () => {
        child.stdout.emit('data', JSON.stringify({ type: 'thread.started', thread_id: name }) + '\n');
        writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result)).then(() => child.emit('close', 0));
      };
      return child;
    } });
    await run('leader', { phase: 'planning' });
    await run('leader', { phase: 'consultation' });
  }
  assert.equal(calls[0].includes('resume'), false);
  assert.equal(calls[1][calls[1].indexOf('resume') + 1], 'first-task');
  assert.equal(calls[2].includes('resume'), false);
  assert.equal(calls[3][calls[3].indexOf('resume') + 1], 'second-task');
});

test('handoffs reference specification and reports, and restore the previous role attempt', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-handoff-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const result = { status: 'completed', summary: 'short summary', artifacts: ['src/example.js'], checks: ['detailed-evidence'], issues: [], decision: 'none', specification: '', specificationEdits: [], manualChecks: [] };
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
