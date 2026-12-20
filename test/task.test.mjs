import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTask, taskSlug } from '../src/task.mjs';
import { saveDraft, approveSpecification } from '../src/specification.mjs';

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'codex-task-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('task names cannot escape their directories or use Windows reserved names', () => {
  for (const name of ['../outside', 'a/b', 'a\\b', 'C:drive', '.', '', 'CON', 'LPT1', 'x'.repeat(61)]) assert.throws(() => taskSlug(name));
  assert.equal(taskSlug('移動 機能'), '移動-機能');
});

test('named and unnamed tasks use readable unique directories without overwriting', async t => {
  const root = await temp(t);
  const first = await createTask(root, { name: 'movement' });
  await writeFile(first.specPath, 'Keep this draft');
  const second = await createTask(root, { name: 'movement' });
  assert.equal(first.taskName, 'movement');
  assert.equal(second.taskName, 'movement-02');
  assert.equal(await readFile(first.specPath, 'utf8'), 'Keep this draft');
  assert.equal((await createTask(root)).taskName, 'task-0001');
  assert.deepEqual((await readdir(join(root, 'tasks'))).sort(), ['movement', 'movement-02', 'task-0001']);
  assert.equal(first.runDir, join(first.taskDir, 'logs'));
  assert.match(await readFile(join(first.taskDir, 'README.md'), 'utf8'), /\]\(logs\/status\.md\)/);
  assert.ok(!(await readdir(root)).includes('runs'));
});

test('edited task specification becomes the approved snapshot in its logs folder', async t => {
  const root = await temp(t);
  const { runDir, specPath } = await createTask(root, { name: 'movement' });
  await saveDraft(runDir, '# Original', 1, specPath);
  await writeFile(specPath, '# Edited outside runs\n');
  assert.equal(await approveSpecification(runDir, specPath), '# Edited outside runs');
  assert.match(await readFile(join(runDir, 'specification.approved.md'), 'utf8'), /Edited outside runs/);
  assert.match(await readFile(join(runDir, 'specification.md'), 'utf8'), /Edited outside runs/);
  assert.equal(await readFile(join(runDir, 'specifications', '01.md'), 'utf8'), '# Original\n');
});
