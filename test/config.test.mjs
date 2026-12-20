import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../src/config.mjs';
import { orchestrate } from '../src/orchestrator.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('configuration defaults and role overrides', () => {
  const config = validateConfig({ maxRounds: 2, roles: { tester: { model: 'example-model', reasoningEffort: 'high', skills: ['project-test'] } } });
  assert.equal(config.maxRounds, 2);
  assert.equal(config.roles.tester.skills[0], 'project-test');
});

test('invalid stages, permissions, and settings are rejected', () => {
  for (const config of [
    { maxRounds: 0 }, { timeoutMs: -1 }, { maxRound: 3 },
    { stages: ['worker', 'reviewer', 'tester', 'leader'] },
    { stages: ['worker', 'tester', '../bad', 'reviewer', 'leader'] },
    { roles: { reviewer: { sandbox: 'workspace-write' } } },
    { roles: { tester: { skills: ['bad\nname'] } } },
    { roles: { worker: { reasoningEffort: 'invalid' } } }
  ]) assert.throws(() => validateConfig(config));
});

test('additional stage participates in completion gate', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-custom-stage-'));
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const stages = ['worker', 'tester', 'verifier', 'reviewer', 'leader'];
  const calls = [];
  const state = await orchestrate({ specification: 'test', runDir, stages, maxRounds: 1, progress() {}, run: async role => {
    calls.push(role);
    return { status: role === 'verifier' ? 'needs_changes' : 'completed', summary: 'test', artifacts: [], checks: role === 'tester' ? ['passed'] : [], issues: [], decision: role === 'leader' ? 'complete' : 'none', specification: '' };
  } });
  assert.deepEqual(calls, [...stages, 'leader']);
  assert.equal(state.status, 'consult');
});
