# codex-orchestration

Codexへの依頼を、実装 → テスト → レビュー → リーダー判断の流れで進めるツールです。

## 必要環境

- Node.js 18以上（外部npmパッケージ不要）
- 実行時は認証済みCodex CLI。`codex exec --help`が動くこと
- AIが変更してよい、専用の検証用リポジトリ

## 起動

```bash
npm test
npm run demo
npm start -- --target ../your-project --config config.json
```

毎回の引数を省く場合、[settings.example.json](settings.example.json)を直下の`settings.json`へコピーし、対象repoと設定ファイルのパスを編集します。
モデル設定は[config.example.json](config.example.json)を直下の`config.json`へコピーして編集できます。
settings内の相対パスはこのリポジトリのルート基準です。コマンドラインの指定は既定設定より優先します。

```bash
cp settings.example.json settings.json
cp config.example.json config.json
# settings.jsonとconfig.jsonを編集してから起動
npm start
```

作業名は`npm start -- --name "movement"`のように指定できます。省略時は`task-0001`等を割り当てます。
同名の作業は`movement-02`等になり、既存の仕様やログを上書きしません。
実行時はリーダーへ依頼を入力します。仕様案は`tasks/<作業名>/specification.md`へ保存され、エディタで編集できます。
`/spec`で全文を表示、`/run`で保存済みファイルを読み直して作業を開始、`/quit`で中止します。
元の提案は作業フォルダ内の`logs/specifications/`、実行に使った確定版は`logs/specification.approved.md`へ保存します。
追加の要望を入力すると、編集済みの案も参照して仕様案を更新します。
既定では最大3サイクルまで自動修正します。解決しない場合はリーダーから続行するか相談します。

担当が続行不能・呼び出しエラーになった場合も、リーダーが問題を整理し、その場で入力を待ちます。
回答を入力したあと、`/retry`で同じ担当を再試行、`/run`で仕様を確定して実装から再実行、`/quit`で終了します。
仕様を変更した場合は`/run`でやり直し、以前のテスト結果を流用しません。確定仕様の履歴は`logs/approved/`へ残します。

`npm run demo`は固定応答による進行確認です。AI呼び出し・コード変更・実テストは行いません。
実運転ではCLIの利用枠を消費し、対象内のコード・テストを編集します。
自動commit、push、依存インストールは工程に含めません。

Codex実行ファイルは`CODEX_BIN`、PATH、Windowsの現在のユーザーにインストールされたCodexアプリの順に探します。
アプリの検出には読み取り専用の`Get-AppxPackage`を使い、PATHやシステム設定は変更しません。
自動検出できない場合、`CODEX_BIN`に実行ファイルの絶対パスを設定できます。
Windowsでは`.exe`を指定してください。シェルスクリプトや`.cmd`のラッパーは対象外です。

```bash
export CODEX_BIN='C:/path/to/codex.exe'
npm run smoke:ai
```

`spawn codex ENOENT`は実行ファイルの探索失敗です。AIのツール実行時に出る
`app runtime provisioning service is unavailable`とは別の段階のエラーです。

## 設定・ログ

設定例は[config.example.json](config.example.json)です。`--config <JSONファイル>`で指定できます。
サイクル数は`maxRounds`、制限時間は`timeoutMs`、工程順は`stages`、役割別の設定は`roles`で指定します。
`roles`ではモデル、推論レベル、CLIプロファイル、sandbox、使用する既存スキルを設定できます。
例えば`roles.leader.model`でリーダー、`roles.tester.model`でテスターのモデルIDを指定します。
省略時はCLIの既定設定を使います。役割別スキルには、その担当の責務に合うものを指定してください。
UTの作成・実行はテスターが担当し、リーダーは各担当の報告から判断します。
実AIの検証でも`npm run smoke:ai -- --config <JSONファイル>`で同じ設定を使えます。
役割の指示は`roles/`、仕様案と実行結果は公開対象外の`tasks/<作業名>/`へまとめます。
ログは`tasks/<作業名>/logs/<役割>/<呼び出し番号>/`に分けて保存します。番号は実行全体の呼び出し順です。
各フォルダには`prompt.txt`、`result.json`、`events.jsonl`、`stderr.log`、`schema.json`、`invocation.json`、`activity.json`があります。
`invocation.json`ではCLIへ渡したモデル指定と起動引数を確認できます。サーバー側の実モデル名を記録するものではありません。
実行中は担当・経過時間・最終イベントを表示します。受信がないことだけで、AIの思考中か停止かを断定するものではありません。
イベント・エラーログは受信中も保存し、`activity.json`に最後の状況を記録します。
`status.md`で現在の工程と担当別の結論、`timeline.jsonl`で工程の履歴、`final-report.md`で終了結果と停止理由を確認できます。
相談中はターミナルと`status.md`に入力待ちと表示します。対話を持たない検証コマンドでは、リーダーの相談内容を記録して終了します。
画面の終了表示は「完了」「中止」「要相談・停止」「エラー・停止」を区別します。
終了したプロセスの実行履歴からの自動復旧は未対応です。

`tasks/`内の`README.md`から仕様案・状況・最終報告を開けます。作業フォルダ単位でまとめて保管・削除できます。
`.gitignore`は作業フォルダ、実行ログ、依存、生成物、環境変数・一般的な認証ファイルを除外します。
公開前には`git status --short`と差分で対象を確認してください。認証ファイルをコピーしないでください。

## TODO

- 工程間で重複する確認の整理
- テスト結果とスキル利用の検証強化
- 中断時の復旧と実行再開
- 完了後の追加依頼と、前の作業からの引き継ぎ
