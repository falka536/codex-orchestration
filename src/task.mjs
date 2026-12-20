import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function taskSlug(name) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('作業名を入力してください。');
  const slug = name.trim().replace(/\s+/gu, '-');
  if ([...slug].length > 60 || !/^[\p{L}\p{N}_-]+$/u.test(slug) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(slug)) {
    throw new Error('作業名は60文字以内の文字・数字・空白・ハイフン・アンダースコアにしてください。Windowsの予約名は使用できません。');
  }
  return slug;
}

export async function createTask(root, { name, demo = false } = {}) {
  const base = name === undefined ? null : taskSlug(name);
  await mkdir(join(root, 'tasks'), { recursive: true });
  for (let number = 1; number <= 10000; number++) {
    const taskName = base ? `${base}${number === 1 ? '' : '-' + String(number).padStart(2, '0')}` : `${demo ? 'demo' : 'task'}-${String(number).padStart(4, '0')}`;
    const taskDir = join(root, 'tasks', taskName);
    const runDir = join(taskDir, 'logs');
    try { await mkdir(taskDir); } catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    await mkdir(runDir);
    await writeFile(join(taskDir, 'README.md'), `# ${taskName}\n\n- [編集する仕様案](specification.md)\n- [現在の状況](logs/status.md)\n- [最終報告](logs/final-report.md)\n- [確定仕様](logs/specification.approved.md)\n`);
    return { taskName, taskDir, runDir, specPath: join(taskDir, 'specification.md') };
  }
  throw new Error('作業名の空き番号がありません。別の作業名を指定してください。');
}
