import test from 'node:test';
import assert from 'node:assert/strict';
import { resultSchema, validateResult } from '../src/contracts.mjs';

const result = { status: 'completed', summary: 'done', artifacts: [], checks: [], issues: [], decision: 'none', specification: '' };

test('structured specification edits and manual checks are validated independently', () => {
  const value = { ...result, specificationEdits: [{ before: 'Reset: tester', after: 'Reset: user' }], manualChecks: ['User checks reset.'] };
  assert.equal(validateResult(value), value);
  assert.equal(validateResult({ ...result }).status, 'completed');
  assert.throws(() => validateResult({ ...result }, { allowLegacy: false }), /specificationEdits/);
  assert.throws(() => validateResult({ ...result, specificationEdits: [] }, { allowLegacy: false }), /manualChecks/);
  assert.equal(validateResult(value, { allowLegacy: false }), value);
  assert.ok(resultSchema.required.includes('manualChecks') && resultSchema.required.includes('specificationEdits'));
  for (const bad of [
    { specificationEdits: ['a change memo'] },
    { specificationEdits: [{ before: '', after: 'new' }] },
    { specificationEdits: [{ before: 'old' }] },
    { specificationEdits: [{ before: 'old', after: 'new', extra: 'ignored' }] },
    { manualChecks: 'User checks reset' }, { manualChecks: [''] }, { manualChecks: [null] },
    { unexpected: true }
  ]) assert.throws(() => validateResult({ ...result, ...bad }));
});
