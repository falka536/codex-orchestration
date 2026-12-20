import { statusLabel } from './reporting.mjs';

export function createTerminalUI(output = process.stdout) {
  let timer, frame = 0, started = 0, lastEvent = 0, label = '', detail = '';
  const clear = () => { if (timer && output.isTTY) output.write('\r\x1b[2K'); };
  const draw = () => {
    const elapsed = Math.floor((Date.now() - started) / 1000);
    const quiet = Math.floor((Date.now() - lastEvent) / 1000);
    const text = `${'|/-\\'[frame++ % 4]} ${label} / ${elapsed}秒 / 最終受信${quiet}秒前 / ${detail}`;
    let visible = '', width = 0;
    for (const character of text) {
      width += character.codePointAt(0) > 255 ? 2 : 1;
      if (width >= (output.columns || 100) - 1) break;
      visible += character;
    }
    output.write(`\r\x1b[2K${visible}`);
  };
  const stop = () => { clear(); clearInterval(timer); timer = undefined; };
  return {
    log(message) { clear(); output.write(message + '\n'); },
    start(role, model) {
      stop(); started = lastEvent = Date.now(); label = `${role} [${model || 'CLI既定モデル'}]`; detail = 'CLIの応答待ち';
      output.write(`\n▶ ${label} を呼び出しています\n`);
      if (output.isTTY) { draw(); timer = setInterval(draw, 200); }
      else timer = setInterval(() => output.write(`… ${label}: ${Math.floor((Date.now() - started) / 1000)}秒経過、${detail}\n`), 15000);
      timer.unref?.();
    },
    activity(event) { lastEvent = Date.now(); detail = event.message; },
    stop,
    finish(state, runDir) {
      stop();
      output.write(`\n========== ${statusLabel(state.status)} ==========\n${state.summary}\n`);
      if (state.blockers?.length) output.write(`\n停止理由:\n${state.blockers.map(issue => `- ${issue}`).join('\n')}\n`);
      if (state.status === 'awaiting_manual') output.write('自動工程は完了しました。最終報告の手動確認項目をユーザーが確認してください。\n');
      else if (state.status !== 'completed') output.write('依頼は完了していません。停止理由と未実行工程を確認してください。\n');
      output.write(`結果: ${runDir}/final-report.md\n状況: ${runDir}/status.md\n`);
    }
  };
}
