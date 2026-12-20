import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { findCodexExecutable } from '../src/executable.mjs';

test('explicit missing executable does not silently fall back', async () => {
  await assert.rejects(findCodexExecutable({ explicit: 'missing.exe', platform: 'win32', env: {}, exists: async () => false, discoverApp: async () => { throw new Error('must not query'); } }), /CODEX_BIN/);
});

test('Windows rejects command wrappers without using a shell', async () => {
  await assert.rejects(findCodexExecutable({ explicit: 'codex.cmd', platform: 'win32', env: {} }), /非対応/);
});

test('PATH executable is preferred to app discovery', async () => {
  const candidate = join('tools with spaces', 'codex.exe');
  const found = await findCodexExecutable({ platform: 'win32', env: { PATH: 'tools with spaces;other' }, exists: async path => path === candidate, discoverApp: async () => { throw new Error('must not query'); } });
  assert.equal(found, candidate);
});

test('Windows discovers installed app when PATH has no codex', async () => {
  const found = await findCodexExecutable({ platform: 'win32', env: {}, exists: async path => path === 'installed/codex.exe', discoverApp: async () => ['stale/codex.exe', 'installed/codex.exe'] });
  assert.equal(found, 'installed/codex.exe');
});

test('discovery failure gives actionable error', async () => {
  await assert.rejects(findCodexExecutable({ platform: 'win32', env: {}, exists: async () => false, discoverApp: async () => { throw new Error('unavailable'); } }), /CODEX_BIN/);
});
