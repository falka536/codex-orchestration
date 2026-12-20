import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexRunner } from '../src/codex-runner.mjs';

async function waitFor(check) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(5);
  }
  throw new Error('Timed out waiting for live log');
}

test('events and last activity are readable before the CLI process exits', async t => {
  const runDir = await mkdtemp(join(tmpdir(), 'codex-live-log-'));
  let child, args;
  t.after(() => rm(runDir, { recursive: true, force: true }));
  const run = createCodexRunner({ target: runDir, runDir, executable: process.execPath, timeoutMs: 5000,
    spawnProcess: (exe, cliArgs) => {
      args = cliArgs;
      child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
      child.stdin.end = () => {};
      return child;
    }
  });
  const running = run('worker', { phase: 'execution' });
  running.catch(() => {});
  try {
    await waitFor(() => Boolean(child));
    child.stdout.emit('data', '{"type":"turn.');
    child.stdout.emit('data', 'started"}\n');
    const callDir = join(runDir, 'worker', '01');
    await waitFor(async () => {
      try {
        const event = await readFile(join(callDir, 'events.jsonl'), 'utf8');
        const activity = JSON.parse(await readFile(join(callDir, 'activity.json'), 'utf8'));
        return event.includes('turn.started') && activity.type === 'turn.started';
      } catch { return false; }
    });
    const result = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '', specificationEdits: [], manualChecks: [] };
    await writeFile(args[args.indexOf('--output-last-message') + 1], JSON.stringify(result));
    child.emit('close', 0);
    assert.equal((await running).status, 'completed');
  } finally {
    child?.emit('close', 1);
    await running.catch(() => {});
  }
});
