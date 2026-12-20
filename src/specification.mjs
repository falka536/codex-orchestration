import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function saveDraft(runDir, text, revision, specPath = join(runDir, 'specification.md')) {
  const content = text.trim();
  if (!content) throw new Error('仕様案が空です。');
  await mkdir(join(runDir, 'specifications'), { recursive: true });
  await writeFile(join(runDir, 'specifications', `${String(revision).padStart(2, '0')}.md`), content + '\n');
  await writeFile(join(runDir, 'specification.md'), content + '\n');
  if (specPath !== join(runDir, 'specification.md')) await writeFile(specPath, content + '\n');
}

export async function approveSpecification(runDir, specPath = join(runDir, 'specification.md')) {
  const specification = (await readFile(specPath, 'utf8')).trim();
  if (!specification) throw new Error('仕様ファイルが空です。編集・保存してから/runしてください。');
  const approvedDir = join(runDir, 'approved');
  await mkdir(approvedDir, { recursive: true });
  const revision = (await readdir(approvedDir)).filter(name => /^\d+\.md$/.test(name)).length + 1;
  await writeFile(join(approvedDir, `${String(revision).padStart(2, '0')}.md`), specification + '\n', { flag: 'wx' });
  await writeFile(join(runDir, 'specification.approved.md'), specification + '\n');
  await writeFile(join(runDir, 'specification.md'), specification + '\n');
  return specification;
}
