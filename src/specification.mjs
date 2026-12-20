import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function validateSpecification(text) {
  const content = text.trim();
  if (!content) throw new Error('仕様ファイルが空です。編集・保存してから/runしてください。');
  const controls = [
    /(?:この相談(?:中)?では|この相談での|相談中は|今回の相談では)[^\n]*(?:実装|テスト|実行|再開)[^\n]*(?:行わない|しない|禁止|対象外)/,
    /(?:追加実行|実行再開|テスト実行)[^\n]*(?:行わず|行わない|しない|せず)[^\n]*(?:コマンド|ユーザー|待)/,
    /(?:仕様確定|実行再開)[^\n]*(?:コマンド待ち|コマンドを待)/,
    /(?:do not|don't|must not)[^\n]*(?:run|execute|resume)[^\n]*(?:during|in) (?:this |the )?consultation/i
  ];
  if (controls.some(pattern => pattern.test(content))) {
    throw new Error('相談中の実行禁止・再開待ちの指示が仕様に含まれています。運用指示は相談の報告へ分け、仕様案から除いてください。');
  }
  return content;
}

export function applySpecificationEdits(text, edits) {
  let content = text.trim();
  for (const edit of edits) {
    if (!edit || typeof edit.before !== 'string' || !edit.before.trim() || typeof edit.after !== 'string') throw new Error('仕様変更のbefore/afterが不正です。');
    const first = content.indexOf(edit.before);
    if (first < 0 || content.indexOf(edit.before, first + 1) >= 0) throw new Error('仕様変更の対象が一意に見つかりません。最新の仕様案に合わせて変更してください。');
    if (edit.before.trim() === content.trim()) throw new Error('仕様全文を変更メモで置き換えることはできません。変更箇所だけを指定してください。');
    content = content.slice(0, first) + edit.after + content.slice(first + edit.before.length);
  }
  return validateSpecification(content);
}

export async function saveConsultationProposal(runDir, response, revision, specPath = join(runDir, 'specification.md')) {
  const before = await readFile(specPath, 'utf8');
  const edits = response.specificationEdits ?? [];
  const proposalDir = join(runDir, 'specification-proposals');
  await mkdir(proposalDir, { recursive: true });
  const proposalPath = join(proposalDir, `${String(revision).padStart(2, '0')}.json`);
  await writeFile(proposalPath, JSON.stringify({ specification: response.specification, specificationEdits: edits, baseSpecification: before }, null, 2), { flag: 'wx' });
  if (!edits.length) return { applied: false, proposalPath };
  const updated = applySpecificationEdits(before, edits);
  if (await readFile(specPath, 'utf8') !== before) throw new Error('提案の保存中に仕様案が編集されたため適用しませんでした。最新の仕様案を確認してください。');
  await saveDraft(runDir, updated, revision, specPath);
  return { applied: true, proposalPath };
}

export async function saveDraft(runDir, text, revision, specPath = join(runDir, 'specification.md')) {
  const content = text.trim();
  if (!content) throw new Error('仕様案が空です。');
  await mkdir(join(runDir, 'specifications'), { recursive: true });
  await writeFile(join(runDir, 'specifications', `${String(revision).padStart(2, '0')}.md`), content + '\n');
  await writeFile(join(runDir, 'specification.md'), content + '\n');
  if (specPath !== join(runDir, 'specification.md')) await writeFile(specPath, content + '\n');
}

export async function approveSpecification(runDir, specPath = join(runDir, 'specification.md')) {
  const specification = validateSpecification(await readFile(specPath, 'utf8'));
  const approvedDir = join(runDir, 'approved');
  await mkdir(approvedDir, { recursive: true });
  const revision = (await readdir(approvedDir)).filter(name => /^\d+\.md$/.test(name)).length + 1;
  await writeFile(join(approvedDir, `${String(revision).padStart(2, '0')}.md`), specification + '\n', { flag: 'wx' });
  await writeFile(join(runDir, 'specification.approved.md'), specification + '\n');
  await writeFile(join(runDir, 'specification.md'), specification + '\n');
  return specification;
}
