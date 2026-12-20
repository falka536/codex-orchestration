import { access, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

export async function loadStartup(args, { root, cwd = process.cwd() }) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!['--demo', '--help', '--target', '--config', '--settings', '--name', '--spec'].includes(flag) || flag in options) throw new Error('引数を確認してください。--helpで使用方法を表示します。');
    options[flag] = ['--demo', '--help'].includes(flag) ? true : args[++i];
    if (!options[flag] || (typeof options[flag] === 'string' && options[flag].startsWith('--'))) throw new Error(`値が必要です: ${flag}`);
  }
  if (options['--help']) return { help: true };
  const settingsPath = options['--settings'] ? resolve(cwd, options['--settings']) : join(root, 'settings.json');
  let settings = {};
  try { settings = JSON.parse(await readFile(settingsPath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' || options['--settings']) throw error; }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || Object.keys(settings).some(key => !['target', 'config'].includes(key))) throw new Error('設定にはtargetとconfigを指定できます。');
  for (const value of Object.values(settings)) if (typeof value !== 'string' || !value.trim()) throw new Error('設定のパスは空でない文字列にしてください。');
  if (options['--demo'] && options['--target']) throw new Error('--demoと--targetは同時指定できません。');
  if (options['--demo'] && options['--spec']) throw new Error('--demoと--specは同時指定できません。');
  const target = options['--target'] ? resolve(cwd, options['--target']) : settings.target ? resolve(root, settings.target) : null;
  let configPath = options['--config'] ? resolve(cwd, options['--config']) : settings.config ? resolve(root, settings.config) : undefined;
  if (!configPath) {
    try { await access(join(root, 'config.json')); configPath = join(root, 'config.json'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (!options['--demo'] && !target) throw new Error('対象repoが未設定です。settings.jsonにtargetを設定するか、--targetを指定してください。');
  const initialSpecPath = options['--spec'] ? resolve(cwd, options['--spec']) : null;
  return { demo: Boolean(options['--demo']), name: options['--name'], target: options['--demo'] ? null : target, configPath, settingsPath, initialSpecPath };
}
