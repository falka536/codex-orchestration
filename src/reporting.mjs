export const statusLabel = status => ({ running: '実行中', completed: '完了', awaiting_manual: '自動工程完了・手動確認待ち', needs_changes: '要修正', blocked: '続行不能', consult: '要相談・停止', failed: 'エラー・停止', waiting: '入力待ち', cancelled: '中止' }[status] ?? status);

export function renderReport(state) {
  const lines = [`# ${statusLabel(state.status)}`, '', `工程: ${state.stage ?? '—'} / サイクル: ${state.round ?? 0}`, '', state.summary ?? '', ''];
  if (state.taskName) lines.splice(2, 0, `作業: ${state.taskName}`, '');
  if (state.blockers?.length) lines.push('## 停止理由', '', ...state.blockers.map(issue => `- ${issue}`), '');
  if (state.manualChecks?.length) lines.push('## ユーザーによる手動確認待ち', '', '自動工程は完了しています。以下は未実施であり、確認済みとしていません。', '', ...state.manualChecks.map(check => `- [ ] ${check}`), '');
  if (state.stages) {
    lines.push('## 工程の状況', '', '| 担当 | 状態 |', '|---|---|');
    for (const role of state.stages) {
      const latest = [...(state.history ?? [])].reverse().find(entry => !entry.stale && entry.role === role && entry.round === state.round && (entry.revision ?? 0) === (state.revision ?? 0) && entry.phase !== 'consultation');
      const label = state.status === 'waiting' && role === 'leader' ? '相談・入力待ち' : state.status === 'running' && state.stage === role ? '実行中' : latest ? statusLabel(latest.result.status) : '未実行';
      lines.push(`| ${role} | ${label} |`);
    }
    lines.push('');
  }
  for (const entry of state.history ?? []) {
    const result = entry.result;
    lines.push(`## ${entry.round}周目 ${entry.role}${entry.phase === 'consultation' ? '（相談）' : ''}: ${statusLabel(result.status)}${entry.stale ? '（無効・参考記録）' : ''}`, '', result.summary, '');
    if (entry.stale) lines.push(`無効化理由: ${entry.invalidatedBy}`, '');
    for (const [title, values] of [['確認結果', result.checks], ['指摘・未確認事項', result.issues], ['成果物', result.artifacts], ['ユーザー担当の手動確認', result.manualChecks ?? []]]) {
      if (values.length) lines.push(`### ${title}`, '', ...values.map(value => `- ${value}`), '');
    }
  }
  if (state.status === 'waiting') lines.push('## 次の対応', '', 'ターミナルでリーダーへの回答を入力してください。/retryで詰まった担当を再実行、/runで保存済み仕様を確定して実装から再実行、/quitで終了します。', '');
  if (['consult', 'failed'].includes(state.status)) lines.push('## 次の対応', '', '停止理由と各担当の結果を確認してください。未実行の工程は完了していません。終了したプロセスからの自動復旧には対応していません。', '');
  return lines.join('\n');
}
