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

test('blocked stage returns to leader before exiting without an interactive handler', async t => {
  const calls = [];
  const state = await execute(t, async role => { calls.push(role); return { ...ok(role), status: 'blocked', issues: ['Browser host unavailable'] }; });
  assert.equal(state.status, 'consult');
  assert.deepEqual(state.blockers, ['Browser host unavailable']);
  assert.deepEqual(calls, ['worker', 'leader']);
});

test('transport failure and malformed output are reported to leader for consultation', async t => {
  for (const run of [async () => { throw new Error('connection failed'); }, async () => ({ status: 'completed' })]) {
    const runDir = await mkdtemp(join(tmpdir(), 'codex-orchestrator-test-'));
    t.after(() => rm(runDir, { recursive: true, force: true }));
    const state = await orchestrate({ specification: 'test', run, runDir, progress() {} });
    assert.equal(state.status, 'consult');
    assert.equal(state.history[0].result.status, 'blocked');
    assert.equal(state.history[1].role, 'leader');
    assert.equal(state.history[1].phase, 'consultation');
  }
});

test('user retry resumes the blocked role and passes the answer without skipping tests', async t => {
  const calls = [];
  let attempts = 0;
  const state = await execute(t, async (role, context) => {
    calls.push(role);
    if (role === 'worker' && ++attempts === 1) return { ...ok(role), status: 'blocked', issues: ['Tool unavailable'] };
    if (role === 'worker') assert.equal(context.feedback.userGuidance, 'Environment repaired');
    return ok(role);
  }, { onConsult: async ({ state, blockedRole }) => {
    assert.equal(state.status, 'waiting');
    assert.equal(blockedRole, 'worker');
    return { action: 'retry', guidance: 'Environment repaired' };
  } });
  assert.equal(state.status, 'completed');
  assert.deepEqual(calls, ['worker', 'leader', 'worker', 'tester', 'reviewer', 'leader']);
  assert.deepEqual(state.blockers, []);
});

test('approved specification change invalidates earlier stage results and restarts from worker', async t => {
  const calls = [];
  let testerCalls = 0;
  const state = await execute(t, async (role, context) => {
    calls.push(role);
    if (role === 'tester' && ++testerCalls === 1) return { ...ok(role), status: 'blocked', issues: ['Clarify criteria'] };
    if (calls.length > 3) assert.equal(context.specification, 'Updated criteria');
    return ok(role);
  }, { onConsult: async () => ({ action: 'restart', specification: 'Updated criteria', guidance: 'Approved change' }) });
  assert.equal(state.status, 'completed');
  assert.equal(state.revision, 1);
  assert.equal(state.specification, 'Updated criteria');
  assert.deepEqual(calls, ['worker', 'tester', 'leader', 'worker', 'tester', 'reviewer', 'leader']);
});

test('cycle limit asks the user before any additional work', async t => {
  const state = await execute(t, async role => ({ ...ok(role), ...(role === 'reviewer' ? { status: 'needs_changes', issues: ['fix'] } : {}) }), {
    maxRounds: 1,
    onConsult: async ({ state }) => {
      assert.equal(state.status, 'waiting');
      assert.match(state.blockers[0], /上限/);
      return { action: 'cancel' };
    }
  });
  assert.equal(state.status, 'cancelled');
  assert.equal(state.history.filter(entry => entry.role === 'worker').length, 1);
});

test('mid-run guidance invalidates a completed candidate before the completion gate', async t => {
  const calls = [];
  let steered = false;
  const state = await execute(t, async (role, context) => {
    calls.push(`${role}:${context.phase}:${context.revision}`);
    if (context.phase === 'consultation') {
      assert.deepEqual(context.results, {});
      assert.equal(context.currentSpecification, 'Changed draft');
    }
    if (context.revision === 1) {
      assert.equal(context.specification, 'Changed criteria');
      assert.equal(context.feedback.userGuidance, 'New requirement');
    }
    return ok(role);
  }, {
    readSteering: async ({ state }) => {
      if (state.stage === 'leader' && !steered) { steered = true; return { action: 'consult', guidance: 'New requirement', currentSpecification: 'Changed draft' }; }
      return null;
    },
    onConsult: async ({ state, reason }) => {
      assert.equal(reason.requireRestart, true);
      assert.equal(state.history.filter(entry => entry.stale).length, 4);
      return { action: 'restart', specification: 'Changed criteria', guidance: 'New requirement' };
    }
  });
  assert.equal(state.status, 'completed');
  assert.equal(state.revision, 1);
  assert.equal(calls.filter(call => call === 'worker:execution:1').length, 1);
  assert.equal(state.history.filter(entry => !entry.stale && entry.phase === 'execution').length, 4);
});

test('mid-run cancellation cannot proceed to the next stage', async t => {
  const calls = [];
  const state = await execute(t, async role => { calls.push(role); return ok(role); }, { readSteering: async () => ({ action: 'cancel' }) });
  assert.equal(state.status, 'cancelled');
  assert.deepEqual(calls, ['worker']);
  assert.equal(state.history[0].stale, true);
});

test('user-owned manual checks finish automatic stages without blocking review or claiming full completion', async t => {
  const calls = [];
  const state = await execute(t, async role => {
    calls.push(role);
    return { ...ok(role), manualChecks: role === 'worker' ? [] : ['User verifies the reset button in the browser.'] };
  }, { onConsult: async () => { throw new Error('Manual checks must not cause a consultation loop'); } });
  assert.deepEqual(calls, ['worker', 'tester', 'reviewer', 'leader']);
  assert.equal(state.status, 'awaiting_manual');
  assert.deepEqual(state.manualChecks, ['User verifies the reset button in the browser.']);
});

test('manual checks cannot bypass automatic failures, missing evidence or unresolved review issues', async t => {
  for (const problem of ['test-failure', 'no-evidence', 'review-issue', 'blocked']) {
    const state = await execute(t, async role => ({ ...ok(role), manualChecks: ['User checks the screen.'],
      ...(role === 'tester' && problem === 'test-failure' ? { status: 'needs_changes', issues: ['Test failed'] } : {}),
      ...(role === 'tester' && problem === 'no-evidence' ? { checks: [] } : {}),
      ...(role === 'reviewer' && problem === 'review-issue' ? { issues: ['Incorrect attack display'] } : {}),
      ...(role === 'tester' && problem === 'blocked' ? { status: 'blocked', issues: ['Runtime unavailable'] } : {})
    }), { maxRounds: 1 });
    assert.equal(state.status, 'consult', problem);
  }
});

test('execution does not start when a specification contains consultation-only prohibitions', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-invalid-spec-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  let called = false;
  await assert.rejects(orchestrate({ specification: 'この相談ではテスト実行、実行再開を行わない。', runDir,
    run: async () => { called = true; return ok('worker'); }, progress() {} }), /相談中の実行禁止/);
  assert.equal(called, false);
});
