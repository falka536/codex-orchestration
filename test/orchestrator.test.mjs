import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orchestrate } from '../src/orchestrator.mjs';
import { createDemoRunner } from '../src/demo-runner.mjs';

const ok = role => ({ status: 'completed', summary: 'ok', artifacts: [], checks: role === 'tester' ? ['node --test: passed'] : [], issues: [], decision: role === 'leader' ? 'complete' : 'none', specification: '' });
async function execute(t, run, options = {}) {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-orchestrator-test-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const state = await orchestrate({ specification: 'Acceptance criteria', run, runDir, progress() {}, ...options });
  assert.equal(JSON.parse(await readFile(join(runDir, 'state.json'), 'utf8')).status, state.status);
  return state;
}

test('fixed order, revision, and feedback propagation', async t => {
  const calls = [];
  const demo = createDemoRunner();
  const state = await execute(t, async (role, context) => {
    calls.push(role);
    if (context.round === 2 && role === 'worker') assert.equal(context.feedback.results.leader.decision, 'revise');
    return demo(role, context);
  });
  assert.equal(state.status, 'completed');
  assert.deepEqual(calls, ['worker', 'tester', 'reviewer', 'leader', 'worker', 'tester', 'reviewer', 'leader']);
});

test('leader cannot override failed test gate; stops at round limit', async t => {
  const state = await execute(t, async role => ({ ...ok(role), ...(role === 'tester' ? { status: 'needs_changes' } : {}) }), { maxRounds: 2 });
  assert.equal(state.status, 'consult');
  assert.equal(state.round, 2);
});

test('missing test evidence or review issues cannot pass', async t => {
  for (const badRole of ['tester', 'reviewer']) {
    const state = await execute(t, async role => ({ ...ok(role), ...(role === badRole ? (role === 'tester' ? { checks: [] } : { issues: ['bug'] }) : {}) }), { maxRounds: 1 });
    assert.equal(state.status, 'consult');
  }
});

test('blocked stage stops downstream work', async t => {
  const calls = [];
  const state = await execute(t, async role => { calls.push(role); return { ...ok(role), status: 'blocked' }; });
  assert.equal(state.status, 'consult');
  assert.deepEqual(calls, ['worker']);
});

test('transport failure and malformed output persist failed state', async t => {
  for (const run of [async () => { throw new Error('connection failed'); }, async () => ({ status: 'completed' })]) {
    const runDir = await mkdtemp(join(tmpdir(), 'codex-orchestrator-test-'));
    t.after(() => rm(runDir, { recursive: true, force: true }));
    await assert.rejects(orchestrate({ specification: 'test', run, runDir, progress() {} }));
    assert.equal(JSON.parse(await readFile(join(runDir, 'state.json'), 'utf8')).status, 'failed');
  }
});
