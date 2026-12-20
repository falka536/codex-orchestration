import { readFile } from 'node:fs/promises';

export const defaultStages = ['worker', 'tester', 'reviewer', 'leader'];
const roles = ['leader', 'worker', 'tester', 'reviewer'];
const reasoningLevels = ['minimal', 'low', 'medium', 'high', 'xhigh'];

export function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid configuration');
  const allowed = ['maxRounds', 'timeoutMs', 'stages', 'roles'];
  if (Object.keys(config).some(key => !allowed.includes(key))) throw new Error('Unknown configuration key');
  const maxRounds = config.maxRounds ?? 3;
  const timeoutMs = config.timeoutMs ?? 600000;
  const stages = config.stages ?? [...defaultStages];
  if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new Error('maxRounds must be a positive integer');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) throw new Error('timeoutMs must be an integer >= 1000');
  if (!Array.isArray(stages) || stages.some(role => typeof role !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(role)) || new Set(stages).size !== stages.length) throw new Error('Invalid or duplicate stages');
  if (stages.at(-1) !== 'leader' || roles.some(role => !stages.includes(role)) || !(stages.indexOf('worker') < stages.indexOf('tester') && stages.indexOf('tester') < stages.indexOf('reviewer'))) throw new Error('Keep worker → tester → reviewer order, and leader last');
  const settings = config.roles ?? {};
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid roles configuration');
  for (const [role, value] of Object.entries(settings)) {
    if (!stages.includes(role) || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid role: ${role}`);
    if (Object.keys(value).some(key => !['model', 'reasoningEffort', 'profile', 'sandbox', 'skills'].includes(key))) throw new Error(`Unknown setting for ${role}`);
    for (const key of ['model', 'profile']) if (value[key] !== undefined && (typeof value[key] !== 'string' || !value[key].trim())) throw new Error(`Invalid ${role}.${key}`);
    if (value.reasoningEffort !== undefined && !reasoningLevels.includes(value.reasoningEffort)) throw new Error(`Invalid ${role}.reasoningEffort`);
    if (value.sandbox !== undefined && !['read-only', 'workspace-write'].includes(value.sandbox)) throw new Error(`Invalid ${role}.sandbox`);
    if (['leader', 'reviewer'].includes(role) && value.sandbox === 'workspace-write') throw new Error(`${role} must remain read-only`);
    if (value.skills !== undefined && (!Array.isArray(value.skills) || value.skills.some(skill => typeof skill !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_:-]*$/.test(skill)))) throw new Error(`Invalid ${role}.skills`);
  }
  return { maxRounds, timeoutMs, stages, roles: settings };
}

export async function loadConfig(path) {
  return validateConfig(path ? JSON.parse(await readFile(path, 'utf8')) : {});
}
