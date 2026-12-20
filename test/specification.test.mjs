import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySpecificationEdits, approveSpecification, saveConsultationProposal, saveDraft, validateSpecification } from '../src/specification.mjs';

const original = '# Battle\n\n## Rules\nTwo teams, two units each.\nMovement: 3 steps.\n\n## Acceptance\nReset requires an automated check.\nAttack after moving is allowed.\n\n## Manual\nUser checks the board display.';
async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'codex-specification-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  await saveDraft(path, original, 1);
  return path;
}

test('consultation edits preserve the complete specification and its original snapshot', async t => {
  const path = await directory(t);
  const before = 'Reset requires an automated check.';
  const after = 'User checks reset manually; it is not an automated acceptance gate.';
  const result = await saveConsultationProposal(path, { specification: '', specificationEdits: [{ before, after }] }, 2);
  assert.equal(result.applied, true);
  assert.equal(await approveSpecification(path), original.replace(before, after));
  assert.equal(await readFile(join(path, 'specifications', '01.md'), 'utf8'), original + '\n');
  assert.match(await readFile(result.proposalPath, 'utf8'), /baseSpecification/);
});

test('a short change memo is recorded without replacing the executable specification', async t => {
  const path = await directory(t);
  const response = { specification: '## Change proposal\nSkip reset verification. Everything else is unchanged.' };
  const result = await saveConsultationProposal(path, response, 2);
  assert.equal(result.applied, false);
  assert.equal(await readFile(join(path, 'specification.md'), 'utf8'), original + '\n');
  assert.equal(await approveSpecification(path), original);
  assert.equal(JSON.parse(await readFile(result.proposalPath, 'utf8')).specification, response.specification);
});

test('invalid or ambiguous edits cannot partially change the working specification', async t => {
  const path = await directory(t);
  for (const edits of [
    [{ before: 'Movement: 3 steps.', after: 'Movement: 2 steps.' }, { before: 'missing anchor', after: 'new text' }],
    [{ before: '##', after: '#' }],
    [{ before: original, after: 'Only a change memo.' }],
    [{ before: 'Movement: 3 steps.', after: 'この相談では実装変更、テスト実行、仕様確定、実行再開を行わない。' }]
  ]) {
    await assert.rejects(saveConsultationProposal(path, { specification: '', specificationEdits: edits }, 2 + (await readdir(join(path, 'specification-proposals')).catch(() => [])).length));
    assert.equal(await readFile(join(path, 'specification.md'), 'utf8'), original + '\n');
  }
  assert.equal(applySpecificationEdits(original, []), original);
});

test('consultation execution restrictions are rejected before approval or execution', async t => {
  const path = await directory(t);
  for (const restriction of [
    'この相談では実装変更、テスト実行、仕様確定、実行再開を行わない。',
    '追加実行は行わず、ユーザーのコマンドを待つ。',
    '仕様確定・実行再開はユーザーのコマンド待ちです。',
    'Do not run tests during this consultation.'
  ]) {
    await writeFile(join(path, 'specification.md'), original + '\n' + restriction);
    await assert.rejects(approveSpecification(path), /相談中の実行禁止/);
  }
  assert.ok(!(await readdir(path)).includes('approved'));
  assert.equal(validateSpecification(original + '\n依存追加、commit/pushは禁止。'), original + '\n依存追加、commit/pushは禁止。');
});
